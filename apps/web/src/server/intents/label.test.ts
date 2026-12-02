import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { createFakeIntentClaude, type FakeScript } from "../ai/fake-claude";
import { recordUsage } from "../ai/usage";
import { newProject, toolCall } from "../analytics/test-fixtures";
import { run } from "../sessions/queries";
import { BATCH_SIZE, DAILY_TOKEN_BUDGET, MAX_ACTIVE_INTENTS, SEED_MIN_SESSIONS, SEED_SAMPLE, SESSION_MARKER } from "./constants";
import { labelProject } from "./label";
import { acquireLease, releaseLease } from "./lease";
import { countPending } from "./pending";
import { createIntents, listIntents } from "./store";

const at = (hhmm: string) => `2026-11-20T${hhmm}:00Z`;
const NOW = new Date(at("12:00"));

async function setup(n: number, hhmm = "08:00", o: { intents?: string[] } = {}) {
  const p = await newProject("label-test");
  if (n > 0) {
    await p.ingest(Array.from({ length: n }, (_, i) => toolCall({ anonymous_id: `a${i}`, timestamp: at(hhmm) })));
  }
  const intents = o.intents ? await createIntents(p.projectId, o.intents.map((label) => ({ label, description: "" })), "claude") : [];
  return { ...p, intents };
}

type LabelRow = { session_id: string; intent_id: string; goal: string; provisional: number; last_event_ms: string; classified_at: string };
async function labels(projectId: string) {
  return run<LabelRow>(
    `SELECT session_id, intent_id, goal, provisional, last_event_ms, classified_at
     FROM session_intents FINAL WHERE project_id = {projectId:String} ORDER BY session_id`,
    { projectId },
  );
}

/** The fake, also capturing each request's tools. */
function capturing(script?: FakeScript) {
  const fake = createFakeIntentClaude(script);
  const tools: Anthropic.Tool[][] = [];
  const claude = {
    messages: {
      create(p: Anthropic.MessageCreateParamsNonStreaming) {
        tools.push((p.tools ?? []) as Anthropic.Tool[]);
        return fake.messages.create(p);
      },
    },
  };
  return { claude, calls: fake.calls, tools };
}

const markers = (user: string) => user.split("\n").filter((l) => l.startsWith(SESSION_MARKER)).length;

describe("labelProject", () => {
  it("seeds intents from up to SEED_SAMPLE summaries then labels every pending session", { timeout: 90_000 }, async () => {
    const n = SEED_SAMPLE + 5;
    const { projectId } = await setup(n);
    const { claude, calls } = capturing();
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 100 });
    expect(r).toEqual({ labelled: n, skipped: 0, seeded: true, stoppedBy: "done" });
    expect(calls[0]!.tool).toBe("seed_intents");
    expect(markers(calls[0]!.user)).toBe(SEED_SAMPLE);
    expect(calls[0]!.user).toContain("<sessions>");
    expect(calls.slice(1).map((c) => c.tool)).toEqual(Array(Math.ceil(n / BATCH_SIZE)).fill("assign_intents"));
    const intents = await listIntents(projectId);
    expect(intents).toHaveLength(8);
    const rows = await labels(projectId);
    expect(rows).toHaveLength(n);
    expect(rows.every((l) => intents.some((i) => i.id === l.intent_id))).toBe(true);
    expect(await countPending(projectId, NOW)).toBe(0);
  });

  it("returns too_few and calls Claude zero times below SEED_MIN_SESSIONS ended sessions", async () => {
    const { projectId, ingest } = await setup(SEED_MIN_SESSIONS - 1);
    await ingest(Array.from({ length: 5 }, (_, i) => toolCall({ anonymous_id: `live${i}`, timestamp: at("11:50") })));
    const { claude, calls } = capturing();
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
    expect(r).toEqual({ labelled: 0, skipped: 0, seeded: false, stoppedBy: "too_few" });
    expect(calls).toHaveLength(0);
    // the lease was released
    expect(await acquireLease(projectId)).toBe(true);
  });

  it("writes provisional=1 for active sessions and relabels them once they end", async () => {
    const { projectId, intents } = await setup(1, "11:55", { intents: ["Plan a trip"] });
    const { claude } = capturing();
    expect(await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 })).toMatchObject({ labelled: 1, stoppedBy: "done" });
    let [row] = await labels(projectId);
    expect(row).toMatchObject({ intent_id: intents[0]!.id, provisional: 1, goal: "Get something done with the agent" });
    expect(Number(row!.last_event_ms)).toBe(Date.parse(at("11:55")));
    expect(row!.classified_at).toBe("2026-11-20 12:00:00.000");
    expect(await countPending(projectId, NOW)).toBe(0);

    const later = new Date(at("12:30"));
    expect(await countPending(projectId, later)).toBe(1);
    expect(await labelProject({ claude, now: later }, projectId, { maxBatches: 5 })).toMatchObject({ labelled: 1 });
    [row] = await labels(projectId);
    expect(row).toMatchObject({ provisional: 0, classified_at: "2026-11-20 12:30:00.000" });
    expect(await countPending(projectId, later)).toBe(0);
  });

  it("creates a new intent for new_intent and maps a duplicate-label proposal onto the existing one", async () => {
    const { projectId, intents } = await setup(2, "08:00", { intents: ["Find cheap flights"] });
    const proposals = [
      { label: "Book a hotel", description: "Sessions booking a hotel." },
      { label: "find cheap flights!", description: "dup" },
    ];
    const { claude, tools } = capturing((tool, input) => {
      const { labels: ls } = input as { labels: { session_id: string }[] };
      return {
        labels: ls.map((l, i) => ({ session_id: l.session_id, goal: "g", new_intent: proposals[i], confidence: 0.7 })),
      };
    });
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
    expect(r).toMatchObject({ labelled: 2, skipped: 0 });
    expect(JSON.stringify(tools[0]![0]!.input_schema)).toContain("new_intent");
    const all = await listIntents(projectId);
    expect(all.map((i) => i.label)).toEqual(["Find cheap flights", "Book a hotel"]);
    const ids = (await labels(projectId)).map((l) => l.intent_id).sort();
    expect(ids).toEqual([intents[0]!.id, all[1]!.id].sort());
  });

  it("skips labels with an unknown intent_id or a session_id outside the batch", async () => {
    const { projectId } = await setup(3, "08:00", { intents: ["Plan a trip"] });
    const { claude, calls } = capturing((tool, input) => {
      const { labels: ls } = input as { labels: { session_id: string; intent_id: string }[] };
      return {
        labels: [
          { ...ls[0], intent_id: "int_nope" },
          { ...ls[1], session_id: "ffffffffffffffff" },
          ls[2],
        ],
      };
    });
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
    expect(r).toEqual({ labelled: 1, skipped: 2, seeded: false, stoppedBy: "done" });
    expect(calls).toHaveLength(1);
    expect(await labels(projectId)).toHaveLength(1);
  });

  describe("leaves the batch unlabelled and returns when Claude throws (api, invalid, budget)", () => {
    it("api", async () => {
      const { projectId } = await setup(3, "08:00", { intents: ["Plan a trip"] });
      const claude = { messages: { create: async () => Promise.reject(new Error("overloaded")) } };
      const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
      expect(r).toEqual({ labelled: 0, skipped: 3, seeded: false, stoppedBy: "done" });
      expect(await labels(projectId)).toHaveLength(0);
    });

    it("invalid", async () => {
      const { projectId } = await setup(3, "08:00", { intents: ["Plan a trip"] });
      const { claude, calls } = capturing(() => ({ labels: "nope" }));
      const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
      expect(r).toEqual({ labelled: 0, skipped: 3, seeded: false, stoppedBy: "done" });
      expect(calls).toHaveLength(2); // one retry
      expect(await labels(projectId)).toHaveLength(0);
    });

    it("budget", async () => {
      const { projectId } = await setup(3, "08:00", { intents: ["Plan a trip"] });
      await recordUsage(projectId, DAILY_TOKEN_BUDGET, 0);
      const { claude, calls } = capturing();
      const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
      expect(r).toEqual({ labelled: 0, skipped: 0, seeded: false, stoppedBy: "budget" });
      expect(calls).toHaveLength(0);
      expect(await labels(projectId)).toHaveLength(0);
      expect(await acquireLease(projectId)).toBe(true);
    });
  });

  it("stops after maxBatches and after timeBudgetMs", { timeout: 60_000 }, async () => {
    const a = await setup(BATCH_SIZE + 5, "08:00", { intents: ["Plan a trip"] });
    const r1 = await labelProject({ claude: capturing().claude, now: NOW }, a.projectId, { maxBatches: 1 });
    expect(r1).toEqual({ labelled: BATCH_SIZE, skipped: 0, seeded: false, stoppedBy: "batches" });
    expect(await countPending(a.projectId, NOW)).toBe(5);

    const b = await setup(BATCH_SIZE + 5, "08:00", { intents: ["Plan a trip"] });
    const r2 = await labelProject({ claude: capturing().claude, now: NOW }, b.projectId, { maxBatches: 10, timeBudgetMs: 0 });
    expect(r2).toEqual({ labelled: BATCH_SIZE, skipped: 0, seeded: false, stoppedBy: "time" });
  });

  it("returns 'lease' without calling Claude when another run holds the lease", async () => {
    const { projectId } = await setup(2, "08:00", { intents: ["Plan a trip"] });
    expect(await acquireLease(projectId)).toBe(true);
    const { claude, calls } = capturing();
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
    expect(r).toEqual({ labelled: 0, skipped: 0, seeded: false, stoppedBy: "lease" });
    expect(calls).toHaveLength(0);
    await releaseLease(projectId);
  });

  it("writes a clamped goal instead of skipping the batch when the model's goal is too long", async () => {
    const { projectId } = await setup(2, "08:00", { intents: ["Plan a trip"] });
    const { claude } = capturing((tool, input) => {
      const { labels: ls } = input as { labels: { session_id: string; intent_id: string }[] };
      return { labels: ls.map((l) => ({ ...l, goal: "x".repeat(300), confidence: 2 })) };
    });
    const r = await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 });
    expect(r).toMatchObject({ labelled: 2, skipped: 0 });
    expect((await labels(projectId)).map((l) => l.goal)).toEqual(["x".repeat(120), "x".repeat(120)]);
  });

  it("labels the newest pending sessions first with order 'newest'", async () => {
    const { projectId, ingest } = await setup(BATCH_SIZE, "08:00", { intents: ["Plan a trip"] });
    await ingest([toolCall({ anonymous_id: "pitch", timestamp: at("10:00") })]);
    const r = await labelProject({ claude: capturing().claude, now: NOW }, projectId, { maxBatches: 1, order: "newest" });
    expect(r).toMatchObject({ labelled: BATCH_SIZE, stoppedBy: "batches" });
    const pitch = await run<{ n: string }>(
      `SELECT count() AS n FROM session_intents FINAL WHERE project_id = {projectId:String} AND last_event_ms = {ms:Int64}`,
      { projectId, ms: Date.parse(at("10:00")) },
    );
    expect(Number(pitch[0]!.n)).toBe(1);
  });

  it("omits new_intent from the tool schema when the project is at MAX_ACTIVE_INTENTS", async () => {
    const names = Array.from({ length: MAX_ACTIVE_INTENTS }, (_, i) => `Intent ${i}`);
    const { projectId } = await setup(1, "08:00", { intents: names });
    const { claude, calls, tools } = capturing();
    expect(await labelProject({ claude, now: NOW }, projectId, { maxBatches: 5 })).toMatchObject({ labelled: 1 });
    expect(tools[0]![0]!.name).toBe("assign_intents");
    expect(JSON.stringify(tools[0]![0]!.input_schema)).not.toContain("new_intent");
    expect(calls[0]!.user.match(/^- int_\S+: Intent \d+ — /gm)).toHaveLength(MAX_ACTIVE_INTENTS);
  });
});
