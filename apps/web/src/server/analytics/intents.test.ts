import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { intents } from "../db/schema";
import { createIntents, listIntents, writeLabels } from "../intents/store";
import { run, SESSIONS_CTE } from "../sessions/queries";
import type { AnalyticsFilters } from "./filters";
import { getIntentDetails, getIntentStats } from "./intents";
import { newProject, toolCall, track, ev } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("intents-test"));
});

// Range: 7 UTC days, 2026-11-15 .. 2026-11-21; previous range 2026-11-08 .. 2026-11-14.
const filters = (o: Partial<AnalyticsFilters> = {}): AnalyticsFilters => ({
  projectId,
  from: new Date("2026-11-15T00:00:00Z"),
  to: new Date("2026-11-22T00:00:00Z"),
  client: "all",
  includeSynthetic: true,
  ...o,
});
const u = (id: string) => ({ user_id: id, anonymous_id: `anon_${id}` });
const call = (actor: string, ts: string, o: Record<string, unknown> = {}) =>
  toolCall({ anonymous_id: actor, timestamp: ts, ...o });

async function mk(...labels: string[]) {
  return createIntents(projectId, labels.map((label) => ({ label, description: `${label} d` })), "claude");
}

/** Labels the sessions of the given actors (by user_id or anonymous_id) with an intent. */
async function label(map: Record<string, string>) {
  const rows = await run<{ session_id: string; first_event_id: string; actor: string; ended_ms: string }>(
    `WITH ${SESSIONS_CTE} SELECT session_id, first_event_id, actor, ended_ms FROM sessions`,
    { projectId },
  );
  await writeLabels(
    rows
      .filter((r) => map[r.actor])
      .map((r) => ({
        projectId,
        firstEventId: r.first_event_id,
        sessionId: r.session_id,
        intentId: map[r.actor],
        goal: `goal of ${r.actor}`,
        confidence: 0.9,
        provisional: false,
        lastEventMs: Number(r.ended_ms),
        classifiedAt: new Date(),
        model: "m",
      })),
  );
}

describe("getIntentStats", () => {
  it("counts sessions, success, made-up ID and converts per intent with the spec definitions", async () => {
    const [a] = await mk("Alpha");
    await ingest([
      // u1: 2 ok calls -> success; converts (placed track)
      call("anon_u1", "2026-11-16T10:00:00Z", { user_id: "u1" }),
      call("anon_u1", "2026-11-16T10:01:00Z", { user_id: "u1" }),
      track({ ...u("u1"), name: "signed_up", timestamp: "2026-11-16T10:02:00Z" }),
      // u2: 1 ok call, no ui, no track -> not success; identified, no conversion
      call("anon_u2", "2026-11-16T11:00:00Z", { user_id: "u2" }),
      // anon3: error -> not success; anonymous
      call("anon3", "2026-11-16T12:00:00Z", { is_error: true }),
      call("anon3", "2026-11-16T12:01:00Z"),
      call("anon3", "2026-11-16T12:02:00Z"),
      // anon4: flagged, 2 ok calls -> not success
      call("anon4", "2026-11-16T13:00:00Z", { suspect_fabricated_id: true }),
      call("anon4", "2026-11-16T13:01:00Z"),
      call("anon4", "2026-11-16T13:02:00Z"),
      // anon5: widget action only -> success (ui_actions > 0)
      call("anon5", "2026-11-16T14:00:00Z", { is_error: false }),
      ev({ type: "widget_action", anonymous_id: "anon5", timestamp: "2026-11-16T14:01:00Z", widget_id: "w", action: "click", properties: {} }),
    ]);
    // an identified session's actor is its user id
    await label({ u1: a.id, u2: a.id, anon3: a.id, anon4: a.id, anon5: a.id });

    const [s] = await getIntentStats(filters(), "signed_up");
    expect(s).toMatchObject({ intentId: a.id, label: "Alpha", description: "Alpha d", sessions: 5 });
    expect(s.success).toBeCloseTo(2 / 5); // u1 and anon5
    expect(s.madeUpId).toBeCloseTo(1 / 5);
    expect(s.converts).toBeCloseTo(1 / 2); // 1 of 2 identified sessions
  });

  it("folds a merged source's sessions into its target", async () => {
    const [a, b] = await mk("Alpha", "Beta");
    await ingest([
      call("x1", "2026-11-16T10:00:00Z"),
      call("x2", "2026-11-16T11:00:00Z"),
      call("x3", "2026-11-16T12:00:00Z"),
    ]);
    await label({ x1: a.id, x2: a.id, x3: b.id });
    await getDb().update(intents).set({ mergedInto: b.id }).where(eq(intents.id, a.id));
    const stats = await getIntentStats(filters(), null);
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ intentId: b.id, sessions: 3 });
  });

  it("trend is 'new' when the previous range had 0 sessions, else the relative change", async () => {
    const [a, b] = await mk("Alpha", "Beta");
    await ingest([
      call("n1", "2026-11-16T10:00:00Z"), // Alpha, current
      call("p1", "2026-11-10T10:00:00Z"), // Beta, previous
      call("p2", "2026-11-11T10:00:00Z"), // Beta, previous
      call("c1", "2026-11-16T10:00:00Z"), // Beta, current x3
      call("c2", "2026-11-17T10:00:00Z"),
      call("c3", "2026-11-18T10:00:00Z"),
    ]);
    await label({ n1: a.id, p1: b.id, p2: b.id, c1: b.id, c2: b.id, c3: b.id });
    const stats = await getIntentStats(filters(), null);
    const byId = new Map(stats.map((s) => [s.intentId, s]));
    expect(byId.get(a.id)).toMatchObject({ sessions: 1, prevSessions: 0, trend: "new" });
    expect(byId.get(b.id)).toMatchObject({ sessions: 3, prevSessions: 2 });
    expect(byId.get(b.id)?.trend).toBeCloseTo(0.5);
    expect(stats.map((s) => s.intentId)).toEqual([b.id, a.id]);
  });

  it("converts is null when there is no key conversion", async () => {
    const [a] = await mk("Alpha");
    await ingest([call("anon_u1", "2026-11-16T10:00:00Z", { user_id: "u1" })]);
    await label({ u1: a.id });
    const [s] = await getIntentStats(filters(), null);
    expect(s.converts).toBeNull();
  });

  it("returns [] and no NaN for a project with no labels", async () => {
    await mk("Alpha");
    expect(await getIntentStats(filters(), "signed_up")).toEqual([]);
    await ingest([call("z1", "2026-11-16T10:00:00Z")]);
    expect(await getIntentStats(filters(), "signed_up")).toEqual([]);
  });

  it("converts is null when no session of the intent is identified", async () => {
    const [a] = await mk("Alpha");
    await ingest([call("z1", "2026-11-16T10:00:00Z")]);
    await label({ z1: a.id });
    const [s] = await getIntentStats(filters(), "signed_up");
    expect(s.converts).toBeNull();
    expect(Number.isNaN(s.success)).toBe(false);
  });
});

describe("getIntentDetails", () => {
  it("returns a filled daily series, the client split and 3 newest examples including merged sources", async () => {
    const [a, b] = await mk("Alpha", "Beta");
    await ingest([
      call("d1", "2026-11-16T10:00:00Z"),
      call("d2", "2026-11-17T10:00:00Z", { client: "chatgpt" }),
      call("d3", "2026-11-18T10:00:00Z"),
      call("d4", "2026-11-19T10:00:00Z"),
      call("d5", "2026-11-19T11:00:00Z"),
    ]);
    await label({ d1: a.id, d2: a.id, d3: b.id, d4: b.id, d5: b.id });
    await getDb().update(intents).set({ mergedInto: b.id }).where(eq(intents.id, a.id));
    const m = await getIntentDetails(filters(), await listIntents(projectId, { includeMerged: true }), [b.id]);
    const d = m.get(b.id)!;
    expect(d.daily).toHaveLength(7);
    expect(d.daily.find((x) => x.day === "2026-11-19")?.sessions).toBe(2);
    expect(d.daily.reduce((n, x) => n + x.sessions, 0)).toBe(5);
    expect(d.byClient.find((c) => c.client === "chatgpt")?.sessions).toBe(1);
    expect(d.examples).toHaveLength(3);
    expect(d.examples[0].goal).toBe("goal of d5");
  });
});
