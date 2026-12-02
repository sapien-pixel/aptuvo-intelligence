import { getClickHouse } from "../clickhouse";
import { beforeEach, describe, expect, it } from "vitest";
import type { AnalyticsFilters } from "./filters";
import { type FunnelDef, FunnelDefSchema, runFunnel, stepOptions } from "./funnels";
import { ev, newProject, toolCall, track } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("funnels-test"));
});

// Range: 2026-11-10 .. 2026-11-25 (exclusive).
const filters = (o: Partial<AnalyticsFilters> = {}): AnalyticsFilters => ({
  projectId,
  from: new Date("2026-11-10T00:00:00Z"),
  to: new Date("2026-11-26T00:00:00Z"),
  client: "all",
  includeSynthetic: true,
  ...o,
});

const tools = (names: string[], o: Partial<FunnelDef> = {}): FunnelDef => ({
  name: "F",
  steps: names.map((tool) => ({ kind: "tool" as const, tool })),
  windowKind: "session",
  windowDays: 7,
  ...o,
});

/** One session for `actor`: tool calls one minute apart starting at `start`. */
const session = (actor: string, start: string, names: string[], o: Record<string, unknown> = {}) =>
  names.map((tool_name, i) =>
    toolCall({
      anonymous_id: actor,
      tool_name,
      timestamp: new Date(Date.parse(start) + i * 60_000).toISOString(),
      ...o,
    }),
  );

const counts = (r: Awaited<ReturnType<typeof runFunnel>>) => r.steps.map((s) => s.count);

describe("runFunnel", () => {
  it("session funnel: 4 sessions → counts [4,3,2,1] with fromPrev/fromFirst", async () => {
    await ingest([
      ...session("a", "2026-11-20T10:00:00Z", ["s1"]),
      ...session("b", "2026-11-20T10:00:00Z", ["s1", "s2"]),
      ...session("c", "2026-11-20T10:00:00Z", ["s1", "s2", "s3"]),
      ...session("d", "2026-11-20T10:00:00Z", ["s1", "s2", "s3", "s4"]),
    ]);
    const r = await runFunnel(filters(), tools(["s1", "s2", "s3", "s4"]));
    expect(r.steps).toEqual([
      { label: "s1", count: 4, fromPrev: null, fromFirst: 1, flaggedRate: 0 },
      { label: "s2", count: 3, fromPrev: 3 / 4, fromFirst: 3 / 4, flaggedRate: 0 },
      { label: "s3", count: 2, fromPrev: 2 / 3, fromFirst: 2 / 4, flaggedRate: 0 },
      { label: "s4", count: 1, fromPrev: 1 / 2, fromFirst: 1 / 4, flaggedRate: 0 },
    ]);
    expect(r.byClient).toEqual([
      { client: "chatgpt", counts: [0, 0, 0, 0] },
      { client: "claude", counts: [4, 3, 2, 1] },
      { client: "other", counts: [0, 0, 0, 0] },
    ]);
  });

  it("steps must occur in order within a session", async () => {
    await ingest([
      ...session("rev", "2026-11-20T10:00:00Z", ["s2", "s1"]),
      // Same actor, a second session 2 h later: s2 there doesn't continue the first session.
      ...session("split", "2026-11-20T10:00:00Z", ["s1"]),
      ...session("split", "2026-11-20T12:00:00Z", ["s2"]),
    ]);
    expect(counts(await runFunnel(filters(), tools(["s1", "s2"])))).toEqual([2, 0]);
  });

  it("a signed_up track placed in the session completes the last step", async () => {
    const u = { user_id: "u1", anonymous_id: "a1" };
    const v = { user_id: "u2", anonymous_id: "a2" };
    await ingest([
      toolCall({ ...u, tool_name: "save", timestamp: "2026-11-20T10:00:00Z" }),
      track({ ...u, name: "signed_up", timestamp: "2026-11-20T10:05:00Z" }),
      // u2's sign-up comes 2 h after the session ended: not placed in it.
      toolCall({ ...v, tool_name: "save", timestamp: "2026-11-20T10:00:00Z" }),
      track({ ...v, name: "signed_up", timestamp: "2026-11-20T12:00:00Z" }),
    ]);
    const def: FunnelDef = {
      ...tools(["save"]),
      steps: [
        { kind: "tool", tool: "save" },
        { kind: "track", name: "signed_up" },
      ],
    };
    const r = await runFunnel(filters(), def);
    expect(counts(r)).toEqual([2, 1]);
    expect(r.steps[1]).toMatchObject({ label: "signed_up", flaggedRate: null });
  });

  it("user window: steps across two sessions of one user within 7 days count; 8 days apart don't", async () => {
    await ingest([
      toolCall({ user_id: "near", anonymous_id: "n", tool_name: "s1", timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ user_id: "near", anonymous_id: "n", tool_name: "s2", timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ user_id: "far", anonymous_id: "f", tool_name: "s1", timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ user_id: "far", anonymous_id: "f", tool_name: "s2", timestamp: "2026-11-18T10:00:00Z" }),
    ]);
    const user = await runFunnel(filters(), tools(["s1", "s2"], { windowKind: "user", windowDays: 7 }));
    expect(counts(user)).toEqual([2, 1]);
    // Same data, session window: no session holds both steps.
    expect(counts(await runFunnel(filters(), tools(["s1", "s2"])))).toEqual([2, 0]);
  });

  it("user window: a sign-up track of the user completes the funnel; byClient splits by client", async () => {
    await ingest([
      toolCall({ user_id: "u1", anonymous_id: "a", client: "chatgpt", tool_name: "s1", timestamp: "2026-11-12T10:00:00Z" }),
      toolCall({ user_id: "u1", anonymous_id: "a", client: "claude", tool_name: "s1", timestamp: "2026-11-13T10:00:00Z" }),
      track({ user_id: "u1", anonymous_id: "a", client: "claude", name: "signed_up", timestamp: "2026-11-14T10:00:00Z" }),
    ]);
    const def: FunnelDef = {
      ...tools(["s1"], { windowKind: "user" }),
      steps: [
        { kind: "tool", tool: "s1" },
        { kind: "track", name: "signed_up" },
      ],
    };
    const r = await runFunnel(filters(), def);
    expect(counts(r)).toEqual([1, 1]); // one user, not one per client
    // The track is credited to the client of its attributed (latest earlier) session: claude.
    expect(r.byClient).toEqual([
      { client: "chatgpt", counts: [1, 0] },
      { client: "claude", counts: [1, 1] },
      { client: "other", counts: [0, 0] },
    ]);
    expect(counts(await runFunnel(filters({ client: "chatgpt" }), def))).toEqual([1, 0]);
  });

  it("anonymous actors are excluded from user-window funnels", async () => {
    await ingest([
      ...session("anon_only", "2026-11-20T10:00:00Z", ["s1", "s2"]),
      toolCall({ user_id: "known", anonymous_id: "k", tool_name: "s1", timestamp: "2026-11-20T10:00:00Z" }),
    ]);
    expect(counts(await runFunnel(filters(), tools(["s1", "s2"], { windowKind: "user" })))).toEqual([1, 0]);
  });

  it("flaggedRate on a tool step counts sessions whose matching call was flagged", async () => {
    await ingest([
      ...session("a", "2026-11-20T10:00:00Z", ["s1"]),
      toolCall({ anonymous_id: "a", tool_name: "s2", timestamp: "2026-11-20T10:01:00Z", suspect_fabricated_id: true }),
      ...session("b", "2026-11-20T10:00:00Z", ["s1", "s2"]),
      // c's flagged call is on another tool: doesn't count for s2.
      ...session("c", "2026-11-20T10:00:00Z", ["s1", "s2"]),
      toolCall({ anonymous_id: "c", tool_name: "other", timestamp: "2026-11-20T10:05:00Z", unknown_tool: true }),
      // d flagged on s1 only.
      toolCall({ anonymous_id: "d", tool_name: "s1", timestamp: "2026-11-20T10:00:00Z", unknown_tool: true }),
    ]);
    const r = await runFunnel(filters(), tools(["s1", "s2"]));
    expect(counts(r)).toEqual([4, 3]);
    expect(r.steps.map((s) => s.flaggedRate)).toEqual([1 / 4, 1 / 3]);
    // d stopped at s1 with a flagged call.
    expect(r.droppedWithIssues).toEqual([0, 1]);
  });

  it("widget steps match widget id and action; flaggedRate is null", async () => {
    await ingest([
      ...session("a", "2026-11-20T10:00:00Z", ["s1"]),
      ev({ anonymous_id: "a", type: "widget_action", widget_id: "card", action: "save", properties: {}, timestamp: "2026-11-20T10:02:00Z" }),
      ...session("b", "2026-11-20T10:00:00Z", ["s1"]),
      ev({ anonymous_id: "b", type: "widget_action", widget_id: "card", action: "open", properties: {}, timestamp: "2026-11-20T10:02:00Z" }),
    ]);
    const def: FunnelDef = {
      ...tools(["s1"]),
      steps: [
        { kind: "tool", tool: "s1" },
        { kind: "widget", widgetId: "card", action: "save" },
      ],
    };
    const r = await runFunnel(filters(), def);
    expect(counts(r)).toEqual([2, 1]);
    expect(r.steps[1]).toMatchObject({ label: "card: save", flaggedRate: null });
  });

  it("client and synthetic filters narrow the units", async () => {
    await ingest([
      ...session("a", "2026-11-20T10:00:00Z", ["s1"], { client: "chatgpt" }),
      ...session("b", "2026-11-20T10:00:00Z", ["s1"], { is_synthetic: true }),
      ...session("old", "2026-11-01T10:00:00Z", ["s1"]),
    ]);
    expect(counts(await runFunnel(filters(), tools(["s1", "s2"])))).toEqual([2, 0]);
    expect(counts(await runFunnel(filters({ client: "chatgpt" }), tools(["s1", "s2"])))).toEqual([1, 0]);
    expect(counts(await runFunnel(filters({ includeSynthetic: false }), tools(["s1", "s2"])))).toEqual([1, 0]);
  });

  it("step values with quotes and SQL are passed as parameters and match literally", async () => {
    const evil = `x' OR 1=1 --`;
    const evil2 = `"); DROP TABLE events; --`;
    await ingest([
      ...session("a", "2026-11-20T10:00:00Z", [evil, evil2]),
      ...session("b", "2026-11-20T10:00:00Z", ["x", "y"]),
    ]);
    expect(counts(await runFunnel(filters(), tools([evil, evil2])))).toEqual([1, 1]);
    expect(counts(await runFunnel(filters(), tools([`x' OR '1'='1`, "y"])))).toEqual([0, 0]);
  });

  it("a funnel over tools with no data returns zeros and null rates", async () => {
    const r = await runFunnel(filters(), tools(["nope1", "nope2"]));
    expect(r.steps).toEqual([
      { label: "nope1", count: 0, fromPrev: null, fromFirst: null, flaggedRate: null },
      { label: "nope2", count: 0, fromPrev: null, fromFirst: null, flaggedRate: null },
    ]);
    expect(r.byClient.every((c) => c.counts.every((n) => n === 0))).toBe(true);
  });
});

describe("runFunnel by intent", () => {
  async function label(firstEventId: string, intentId: string) {
    await getClickHouse().insert({
      table: "session_intents",
      format: "JSONEachRow",
      values: [
        {
          project_id: projectId,
          first_event_id: firstEventId,
          session_id: "x",
          intent_id: intentId,
          goal: "g",
          confidence: 0.9,
          provisional: 0,
          last_event_ms: 0,
          classified_at: "2026-11-21 00:00:00.000",
          model: "m",
        },
      ],
    });
  }
  /** Three sessions: a1 (int_a, reaches s2), a2 (int_a, s1 only), b1 (int_b, s1 only); one unlabelled reaching s2. */
  async function seed() {
    const [a1, a2, b1] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await ingest([
      ...session("a1", "2026-11-12T10:00:00Z", ["s1", "s2"]).map((e, i) => (i === 0 ? { ...e, event_id: a1 } : e)),
      ...session("a2", "2026-11-12T11:00:00Z", ["s1"]).map((e) => ({ ...e, event_id: a2 })),
      ...session("b1", "2026-11-12T12:00:00Z", ["s1"]).map((e) => ({ ...e, event_id: b1 })),
      ...session("u0", "2026-11-12T13:00:00Z", ["s1", "s2"]),
    ]);
    await label(a1, "int_a");
    await label(a2, "int_a");
    await label(b1, "int_b");
  }

  it("session funnel with intentIds counts only sessions of those intents", async () => {
    await seed();
    expect(counts(await runFunnel(filters(), tools(["s1", "s2"])))).toEqual([4, 2]);
    expect(counts(await runFunnel(filters({ intentIds: ["int_a"] }), tools(["s1", "s2"])))).toEqual([2, 1]);
    expect(counts(await runFunnel(filters({ intentIds: ["int_a", "int_b"] }), tools(["s1", "s2"])))).toEqual([3, 1]);
    expect(counts(await runFunnel(filters({ intentIds: ["nope"] }), tools(["s1", "s2"])))).toEqual([0, 0]);
  });

  it("funnel byIntent splits each step's counts by session intent", async () => {
    await seed();
    const r = await runFunnel(filters(), tools(["s1", "s2"]));
    expect(r.byIntent).toEqual([
      { intentId: "int_a", counts: [2, 1] },
      { intentId: "", counts: [1, 1] },
      { intentId: "int_b", counts: [1, 0] },
    ]);
  });

  it("user-window funnel attributes a user to the intent of the session holding step 1", async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await ingest([
      toolCall({ user_id: "u1", anonymous_id: "n", event_id: first, tool_name: "s1", timestamp: "2026-11-12T10:00:00Z" }),
      toolCall({ user_id: "u1", anonymous_id: "n", event_id: second, tool_name: "s2", timestamp: "2026-11-15T10:00:00Z" }),
    ]);
    await label(first, "int_a");
    await label(second, "int_b");
    const def = tools(["s1", "s2"], { windowKind: "user" });
    expect((await runFunnel(filters(), def)).byIntent).toEqual([{ intentId: "int_a", counts: [1, 1] }]);
    // The filter keys on the step-1 session: int_a keeps the user whole, int_b (step 2's session) drops them.
    expect(counts(await runFunnel(filters({ intentIds: ["int_a"] }), def))).toEqual([1, 1]);
    expect(counts(await runFunnel(filters({ intentIds: ["int_b"] }), def))).toEqual([0, 0]);
  });
});

describe("stepOptions", () => {
  it("lists tools, widget actions and track names from the last 90 days", async () => {
    const recent = new Date(Date.now() - 86_400_000).toISOString();
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    await ingest([
      toolCall({ tool_name: "b_tool", timestamp: recent }),
      toolCall({ tool_name: "a_tool", timestamp: recent }),
      toolCall({ tool_name: "a_tool", timestamp: recent }),
      toolCall({ tool_name: "made_up", timestamp: recent, unknown_tool: true }),
      toolCall({ tool_name: "old_tool", timestamp: old }),
      ev({ type: "widget_action", widget_id: "card", action: "save", properties: {}, timestamp: recent }),
      track({ user_id: "u", name: "signed_up", timestamp: recent }),
    ]);
    expect(await stepOptions(projectId)).toEqual({
      tools: ["a_tool", "b_tool"],
      widgets: [{ widgetId: "card", action: "save" }],
      tracks: ["signed_up"],
    });
  });
});

describe("FunnelDefSchema", () => {
  const step = { kind: "tool", tool: "t" };
  const base = { name: "F", steps: [step, step], windowKind: "session", windowDays: 7 };

  it("FunnelDefSchema rejects 1 step, 9 steps, empty strings, 129-char strings", () => {
    expect(FunnelDefSchema.safeParse(base).success).toBe(true);
    expect(FunnelDefSchema.safeParse({ ...base, steps: Array(8).fill(step) }).success).toBe(true);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step] }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: Array(9).fill(step) }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, name: "" }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, name: "n".repeat(81) }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "tool", tool: "" }] }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "tool", tool: "t".repeat(129) }] }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "tool", tool: "t".repeat(128) }] }).success).toBe(true);
    expect(
      FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "widget", widgetId: "w", action: "" }] }).success,
    ).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "track", name: "" }] }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, steps: [step, { kind: "sql", q: "x" }] }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, windowKind: "week" }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, windowDays: 0 }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, windowDays: 31 }).success).toBe(false);
    expect(FunnelDefSchema.safeParse({ ...base, windowDays: 1.5 }).success).toBe(false);
  });

  it("defaults the window to one session, 7 days", () => {
    expect(FunnelDefSchema.parse({ name: "F", steps: [step, step] })).toMatchObject({
      windowKind: "session",
      windowDays: 7,
    });
  });
});
