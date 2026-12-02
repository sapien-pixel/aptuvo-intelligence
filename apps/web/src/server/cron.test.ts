import { describe, expect, it, vi } from "vitest";
import { createFakeIntentClaude } from "./ai/fake-claude";
import { newProject, toolCall } from "./analytics/test-fixtures";
import { handleDaily, handleWorker, INSIGHTS_MIN_REMAINING_MS, isCronAuthorized, projectsNeedingWork, runWorker, WORKER_BUDGET_MS } from "./cron";
import { pendingSessions } from "./intents/pending";
import { writeLabels } from "./intents/store";
import { WORKER_BATCHES, WORK_TIME_BUDGET_MS } from "./intents/constants";

const req = (auth?: string, url = "http://x/api/cron/project?projectId=p1", method = "POST") =>
  new Request(url, { method, headers: auth ? { authorization: auth } : {} });

describe("isCronAuthorized", () => {
  it("rejects a missing or wrong bearer and an unset secret", () => {
    expect(isCronAuthorized(req("Bearer s3cret"), "s3cret")).toBe(true);
    expect(isCronAuthorized(req(), "s3cret")).toBe(false);
    expect(isCronAuthorized(req("Bearer nope"), "s3cret")).toBe(false);
    expect(isCronAuthorized(req("s3cret"), "s3cret")).toBe(false);
    expect(isCronAuthorized(req("Bearer undefined"), undefined)).toBe(false);
    expect(isCronAuthorized(req("Bearer "), "")).toBe(false);
  });
});

describe("projectsNeedingWork", () => {
  const at = (hhmm: string) => `2026-11-20T${hhmm}:00Z`;
  const LATER = new Date("2026-12-20T00:00:00Z"); // the events above are then over 14 days old

  async function quietProject(name: string, labelNewestOnly: boolean) {
    const p = await newProject(name);
    await p.ingest([
      toolCall({ anonymous_id: "old", timestamp: at("08:00") }),
      toolCall({ anonymous_id: "new", timestamp: at("10:00") }),
    ]);
    const pending = await pendingSessions(p.projectId, 10, LATER);
    const rows = (labelNewestOnly ? pending.slice(1) : pending).map((s) => ({
      projectId: p.projectId,
      firstEventId: s.firstEventId,
      sessionId: s.sessionId,
      intentId: "int_x",
      goal: "g",
      confidence: 1,
      provisional: false,
      lastEventMs: s.endedMs,
      classifiedAt: LATER,
      model: "m",
    }));
    await writeLabels(rows);
    return p.projectId;
  }

  it("lists a quiet project whose older session is unlabelled behind a newer labelled one", async () => {
    const id = await quietProject("cron-quiet-pending", true);
    expect(await projectsNeedingWork({ now: LATER, listProjectIds: async () => [id] })).toEqual([id]);
  });

  it("does not list a fully labelled quiet project", async () => {
    const id = await quietProject("cron-quiet-done", false);
    expect(await projectsNeedingWork({ now: LATER, listProjectIds: async () => [id] })).toEqual([]);
  });

  it("lists a project with recent sessions without counting its pending sessions", async () => {
    const active = await newProject("cron-active");
    const idle = await newProject("cron-idle");
    await active.ingest([toolCall({ timestamp: new Date().toISOString() })]);
    const count = vi.fn(async () => 0);
    const ids = await projectsNeedingWork({
      listProjectIds: async () => [active.projectId, idle.projectId],
      countPending: count,
    });
    expect(ids).toEqual([active.projectId]);
    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith(idle.projectId, expect.any(Date));
  });
});

describe("daily dispatcher", () => {
  it("calls the worker once per project needing work and reports failures", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) =>
      new Response(null, { status: String(url).includes("b%20") || String(url).endsWith("=b") ? 500 : 200 }),
    );
    const res = await handleDaily(req("Bearer s", "http://x/api/cron/daily", "GET"), {
      secret: "s",
      baseUrl: "https://app.test",
      fetch: fetchMock as unknown as typeof fetch,
      projects: async () => ["a", "b", "c"],
    });
    expect(await res.json()).toEqual({ projects: 3, ok: 2, failed: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.test/api/cron/project?projectId=a");
    expect(init).toMatchObject({ method: "POST", headers: { authorization: "Bearer s" } });
  });

  it("strips a trailing slash from the base URL and gives each request a 10 s timeout signal", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    const res = await handleDaily(req("Bearer s", "http://x/api/cron/daily", "GET"), {
      secret: "s",
      baseUrl: "https://app.test/",
      fetch: fetchMock as unknown as typeof fetch,
      projects: async () => ["a"],
    });
    expect(await res.json()).toEqual({ projects: 1, ok: 1, failed: 0 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.test/api/cron/project?projectId=a");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
  });

  it("returns 401 without the secret and dispatches nothing", async () => {
    const fetchMock = vi.fn();
    const res = await handleDaily(req(undefined, "http://x/api/cron/daily", "GET"), {
      secret: "s",
      baseUrl: "https://app.test",
      fetch: fetchMock as unknown as typeof fetch,
      projects: async () => ["a"],
    });
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("worker route", () => {
  const claude = createFakeIntentClaude();
  const tasks: (() => Promise<void>)[] = [];
  const background = (t: () => Promise<void>) => void tasks.push(t);

  it("answers 202 right away and runs labelling and insights in the background", async () => {
    tasks.length = 0;
    const label = vi.fn(async () => ({ labelled: 4, skipped: 0, seeded: false, stoppedBy: "done" as const }));
    const refreshInsights = vi.fn(async () => "written" as const);
    const deps = { secret: "s", claude, label, refreshInsights, projectExists: async () => true, background };
    expect((await handleWorker(req(), deps)).status).toBe(401);
    expect(tasks).toHaveLength(0);

    const res = await handleWorker(req("Bearer s"), deps);
    expect(res.status).toBe(202);
    expect(label).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(1);
    await tasks[0]!();
    expect(label).toHaveBeenCalledWith({ claude }, "p1", { maxBatches: WORKER_BATCHES, timeBudgetMs: WORK_TIME_BUDGET_MS });
    expect(refreshInsights).toHaveBeenCalledWith("p1", { claude, rewrite: true });
  });

  it("logs a failing background run instead of throwing", async () => {
    tasks.length = 0;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const label = vi.fn(async () => {
      throw new Error("clickhouse down");
    });
    await handleWorker(req("Bearer s"), { secret: "s", claude, label, projectExists: async () => true, background });
    await expect(tasks[0]!()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("answers 404 for an unknown project and 400 without a projectId", async () => {
    tasks.length = 0;
    const deps = { secret: "s", claude, projectExists: async () => false, background };
    expect((await handleWorker(req("Bearer s"), deps)).status).toBe(404);
    expect((await handleWorker(req("Bearer s", "http://x/api/cron/project"), deps)).status).toBe(400);
    expect(tasks).toHaveLength(0);
  });

  it("looks the project up in Postgres by default", async () => {
    tasks.length = 0;
    const p = await newProject("cron-worker");
    const url = `http://x/api/cron/project?projectId=${p.projectId}`;
    expect((await handleWorker(req("Bearer s", url), { secret: "s", claude, background })).status).toBe(202);
    expect(tasks).toHaveLength(1);
  });
});

describe("runWorker", () => {
  const claude = createFakeIntentClaude();
  const labelled = (n: number) => vi.fn(async () => ({ labelled: n, skipped: 0, seeded: false, stoppedBy: "done" as const }));

  it("labels first, then rewrites today's Briefing only when this run labelled sessions", async () => {
    const label = labelled(4);
    const refreshInsights = vi.fn(async () => "written" as const);
    expect(await runWorker("p1", { claude, label, refreshInsights })).toMatchObject({ labelled: 4, insights: "written" });
    expect(label.mock.invocationCallOrder[0]).toBeLessThan(refreshInsights.mock.invocationCallOrder[0]!);
    expect(refreshInsights).toHaveBeenCalledWith("p1", { claude, rewrite: true });

    const none = vi.fn(async () => "fresh" as const);
    expect(await runWorker("p1", { claude, label: labelled(0), refreshInsights: none })).toMatchObject({ insights: "fresh" });
    expect(none).toHaveBeenCalledWith("p1", { claude, rewrite: false });
  });

  it("writes the Briefing from templates when under 15 s of the 60 s budget remain", async () => {
    expect(WORKER_BUDGET_MS).toBe(60_000);
    expect(INSIGHTS_MIN_REMAINING_MS).toBe(15_000);
    let t = 0;
    const label = vi.fn(async () => {
      t += WORKER_BUDGET_MS - INSIGHTS_MIN_REMAINING_MS + 1;
      return { labelled: 1, skipped: 0, seeded: false, stoppedBy: "time" as const };
    });
    const refreshInsights = vi.fn(async () => "written" as const);
    await runWorker("p1", { claude, label, refreshInsights, clock: () => t });
    expect(refreshInsights).toHaveBeenCalledWith("p1", { claude: null, rewrite: true });

    t = 0;
    const onTime = vi.fn(async () => {
      t += WORKER_BUDGET_MS - INSIGHTS_MIN_REMAINING_MS;
      return { labelled: 1, skipped: 0, seeded: false, stoppedBy: "done" as const };
    });
    await runWorker("p1", { claude, label: onTime, refreshInsights, clock: () => t });
    expect(refreshInsights).toHaveBeenLastCalledWith("p1", { claude, rewrite: true });
  });

  it("reports an insights failure without losing the labelling result, and writes templates with Claude off", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = async () => {
      throw new Error("clickhouse down");
    };
    expect(await runWorker("p1", { claude, label: labelled(2), refreshInsights: failing })).toMatchObject({ labelled: 2, insights: "error" });
    expect(error).toHaveBeenCalled();
    error.mockRestore();

    const label = labelled(0);
    const off = vi.fn(async () => "fresh" as const);
    expect(await runWorker("p1", { claude: null, label, refreshInsights: off })).toEqual({ skipped: "labelling disabled", insights: "fresh" });
    expect(label).not.toHaveBeenCalled();
    expect(off).toHaveBeenCalledWith("p1", { claude: null, rewrite: false });
  });

  it("writes a template Briefing with the real refreshInsights", async () => {
    const p = await newProject("cron-run-worker");
    expect(await runWorker(p.projectId, { claude, label: labelled(0) })).toMatchObject({ insights: "written" });
  });
});
