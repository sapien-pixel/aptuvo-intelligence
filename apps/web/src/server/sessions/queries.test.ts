import { beforeEach, describe, expect, it } from "vitest";
import { getClickHouse } from "../clickhouse";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { handleIngest } from "../ingest/handle-ingest";
import { createProjectKey } from "../keys";
import { adjacentSessions, getSessionTimeline, listSessions, SESSIONS_CTE } from "./queries";

let projectId: string;
let key: string;

beforeEach(async () => {
  const [p] = await getDb().insert(projects).values({ name: "sessions-test" }).returning();
  projectId = p.id;
  key = await createProjectKey(projectId);
});

const DAY = "2026-11-20T";
const at = (hhmm: string) => `${DAY}${hhmm}:00Z`;
const range = { from: new Date(`${DAY}00:00:00Z`), to: new Date("2026-11-21T00:00:00Z") };

type Ev = Record<string, unknown>;
const base = (o: Ev = {}): Ev => ({
  event_id: crypto.randomUUID(),
  timestamp: at("00:00"),
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon",
  client: "claude",
  client_name: "c",
  client_version: "1",
  sdk_version: "0",
  is_synthetic: false,
  ...o,
});
const toolCall = (o: Ev = {}): Ev =>
  base({
    type: "tool_call",
    tool_name: "search",
    args: "{}",
    intent_hint: null,
    duration_ms: 5,
    is_error: false,
    error_message: null,
    result_size: 1,
    ...o,
  });

const widgetEvent = (type: "widget_view" | "widget_action", o: Ev = {}): Ev =>
  base({
    type,
    widget_id: "w1",
    action: type === "widget_action" ? "click" : null,
    properties: {},
    ...o,
  });

async function ingest(events: Ev[], now?: Date) {
  const r = await handleIngest({
    authorization: `Bearer ${key}`,
    bodyText: JSON.stringify({ schema_version: 1, events }),
    now,
  });
  expect(r.body).toMatchObject({ rejected: [] });
}
const list = (includeSynthetic = false) =>
  listSessions({ projectId, ...range, includeSynthetic });

describe("sessions", () => {
  it("puts a widget_action 2 minutes after a tool_call in the same session and counts only actions", async () => {
    await ingest([
      toolCall({ timestamp: at("00:00") }),
      widgetEvent("widget_view", { timestamp: at("00:01") }),
      widgetEvent("widget_action", { timestamp: at("00:02"), properties: { id: "t1" } }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ toolCalls: 1, uiActions: 1 });
    const t = await getSessionTimeline({ projectId, sessionId: s[0].sessionId });
    expect(t?.events.map((e) => e.type)).toEqual(["tool_call", "widget_view", "widget_action"]);
    expect(t?.events[2]).toMatchObject({ widgetId: "w1", action: "click", properties: '{"id":"t1"}' });
  });

  it("starts a new session for a widget_action 31 minutes after a tool_call", async () => {
    await ingest([
      toolCall({ timestamp: at("00:00") }),
      widgetEvent("widget_action", { timestamp: at("00:31") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(2);
    expect(s.map((x) => x.uiActions)).toEqual([1, 0]);
  });

  it("splits one actor into two sessions after a 31-minute gap", async () => {
    await ingest([
      toolCall({ timestamp: at("00:00") }),
      toolCall({ timestamp: at("00:10") }),
      toolCall({ timestamp: at("00:41") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(2);
    expect(s.map((x) => x.toolCalls)).toEqual([1, 2]); // newest first
  });

  it("keeps one session when gaps are 29 minutes", async () => {
    await ingest([
      toolCall({ timestamp: at("00:00") }),
      toolCall({ timestamp: at("00:29") }),
      toolCall({ timestamp: at("00:58") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({
      toolCalls: 3,
      startedAt: "2026-11-20T00:00:00.000Z",
      endedAt: "2026-11-20T00:58:00.000Z",
      durationMs: 58 * 60_000,
    });
  });

  it("separates the same user on chatgpt and claude into different sessions", async () => {
    await ingest([
      toolCall({ user_id: "u1", client: "claude", timestamp: at("01:00") }),
      toolCall({ user_id: "u1", client: "chatgpt", timestamp: at("01:01") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(2);
    expect(s.map((x) => x.client).sort()).toEqual(["chatgpt", "claude"]);
    expect(s.every((x) => x.userId === "u1" && x.actor === "u1")).toBe(true);
  });

  it("counts tool calls and errors per session, not identify or session_start", async () => {
    await ingest([
      base({ type: "session_start", timestamp: at("02:00") }),
      toolCall({ timestamp: at("02:01") }),
      toolCall({ timestamp: at("02:02"), is_error: true, error_message: "boom" }),
      base({ type: "identify", traits: {}, timestamp: at("02:03") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ toolCalls: 2, errors: 1 });
    const t = await getSessionTimeline({ projectId, sessionId: s[0].sessionId });
    expect(t?.events.map((e) => e.type)).toEqual([
      "session_start",
      "tool_call",
      "tool_call",
      "identify",
    ]);
  });

  it("excludes track events from sessions", async () => {
    await ingest([
      toolCall({ timestamp: at("02:00") }),
      base({ type: "track", name: "signup", properties: {}, timestamp: at("02:05") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0].durationMs).toBe(0);
  });

  it("excludes synthetic sessions unless includeSynthetic", async () => {
    await ingest([
      toolCall({ anonymous_id: "real", timestamp: at("03:00") }),
      toolCall({ anonymous_id: "synth", is_synthetic: true, timestamp: at("03:00") }),
    ]);
    expect(await list()).toHaveLength(1);
    const all = await list(true);
    expect(all).toHaveLength(2);
    expect(all.filter((x) => x.isSynthetic)).toHaveLength(1);
  });

  it("filters by client when one is given", async () => {
    await ingest([
      toolCall({ anonymous_id: "a1", client: "chatgpt", timestamp: at("03:00") }),
      toolCall({ anonymous_id: "a2", client: "claude", timestamp: at("03:00") }),
    ]);
    expect(await list()).toHaveLength(2);
    const gpt = await listSessions({ projectId, ...range, includeSynthetic: false, client: "chatgpt" });
    expect(gpt.map((s) => s.client)).toEqual(["chatgpt"]);
  });

  it("listSessions filters by client, by flag kind, and by actor", async () => {
    await ingest([
      toolCall({ anonymous_id: "a1", client: "chatgpt", timestamp: at("03:00"), unknown_tool: true }),
      toolCall({ anonymous_id: "a2", client: "claude", timestamp: at("03:00"), suspect_fabricated_id: true, fabricated_arg: "trip_id" }),
      toolCall({ anonymous_id: "a3", client: "claude", timestamp: at("03:00") }),
    ]);
    const q = (o: Partial<Parameters<typeof listSessions>[0]> = {}) =>
      listSessions({ projectId, ...range, includeSynthetic: false, ...o });
    expect((await q({ client: "chatgpt" })).map((s) => s.actor)).toEqual(["a1"]);
    expect((await q({ flag: "any" })).map((s) => s.actor).sort()).toEqual(["a1", "a2"]);
    const unknown = await q({ flag: "unknown_tool" });
    expect(unknown.map((s) => s.actor)).toEqual(["a1"]);
    expect(unknown[0]).toMatchObject({ unknownToolCalls: 1, fabricatedCalls: 0 });
    const fab = await q({ flag: "fabricated" });
    expect(fab.map((s) => s.actor)).toEqual(["a2"]);
    expect(fab[0]).toMatchObject({ unknownToolCalls: 0, fabricatedCalls: 1 });
    expect((await q({ actor: "a3" })).map((s) => s.actor)).toEqual(["a3"]);
    expect(await q({ actor: "nobody" })).toEqual([]);
  });

  it("listSessions filters by tool", async () => {
    await ingest([
      toolCall({ anonymous_id: "a1", tool_name: "search", timestamp: at("03:00") }),
      toolCall({ anonymous_id: "a1", tool_name: "book", timestamp: at("03:01") }),
      toolCall({ anonymous_id: "a2", tool_name: "search", timestamp: at("03:00") }),
    ]);
    const q = (tool: string) => listSessions({ projectId, ...range, includeSynthetic: false, tool });
    expect((await q("book")).map((s) => s.actor)).toEqual(["a1"]);
    expect((await q("search")).map((s) => s.actor).sort()).toEqual(["a1", "a2"]);
    expect(await q("missing")).toEqual([]);
  });

  it("timeline events carry unknownTool, suspectFabricatedId and fabricatedArg", async () => {
    await ingest([
      toolCall({ timestamp: at("06:00"), tool_name: "a" }),
      toolCall({ timestamp: at("06:01"), tool_name: "ghost", unknown_tool: true }),
      toolCall({ timestamp: at("06:02"), tool_name: "b", suspect_fabricated_id: true, fabricated_arg: "trip_id" }),
    ]);
    const [s] = await list();
    const t = await getSessionTimeline({ projectId, sessionId: s.sessionId });
    expect(t?.events.map((e) => [e.unknownTool, e.suspectFabricatedId, e.fabricatedArg])).toEqual([
      [false, false, null],
      [true, false, null],
      [false, true, "trip_id"],
    ]);
    expect(t).toMatchObject({ unknownToolCalls: 1, fabricatedCalls: 1 });
  });

  it("returns a stable sessionId when a later event extends the session", async () => {
    await ingest([toolCall({ timestamp: at("04:00") })]);
    const [before] = await list();
    await ingest([toolCall({ timestamp: at("04:20") })]);
    const [after] = await list();
    expect(after.sessionId).toBe(before.sessionId);
    expect(after.toolCalls).toBe(2);
    expect(after.sessionId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("pads the sessionId to 16 hex chars when the hash has a leading zero byte", async () => {
    // hex() drops leading zero bytes of a UInt64, so ~1 in 256 hashes would give a short id.
    // Find a start second (this project, actor "anon", client "claude") whose hash is < 2^56.
    const rs = await getClickHouse().query({
      query: `SELECT arrayFirst(i -> cityHash64({projectId:String}, 'anon', 'claude',
                toDateTime64('2026-11-20 00:00:00', 3, 'UTC') + toIntervalSecond(i)) < pow(2, 56),
                range(1, 86400)) AS offset`,
      query_params: { projectId },
      format: "JSONEachRow",
    });
    const [{ offset }] = await rs.json<{ offset: number }>();
    expect(offset).toBeGreaterThan(0);
    await ingest([toolCall({ timestamp: new Date(Date.parse(at("00:00")) + offset * 1000).toISOString() })]);
    const [s] = await list();
    expect(s.sessionId).toMatch(/^00[0-9a-f]{14}$/);
    const t = await getSessionTimeline({ projectId, sessionId: s.sessionId });
    expect(t?.sessionId).toBe(s.sessionId);

    // Links from before the padding fix carry the short id; they still resolve.
    const earlier = "2026-11-19T12:00:00Z";
    await ingest([toolCall({ timestamp: earlier })]);
    const legacy = s.sessionId.replace(/^(?:00)+/, "");
    expect(legacy.length).toBeLessThan(16);
    const byLegacy = await getSessionTimeline({ projectId, sessionId: legacy });
    expect(byLegacy?.sessionId).toBe(s.sessionId);
    expect(byLegacy?.events).toHaveLength(1);
    const adj = await adjacentSessions({ projectId, sessionId: legacy });
    expect(adj.previousId).toMatch(/^[0-9a-f]{16}$/);
    expect(adj.nextId).toBeNull();
    expect(await getSessionTimeline({ projectId, sessionId: "x".repeat(8) })).toBeNull();
    expect(await getSessionTimeline({ projectId, sessionId: "0".repeat(17) })).toBeNull();
  });

  it("a sessions read stays small in memory (joins don't use per-query preallocated hash tables)", async () => {
    // ClickHouse's default parallel_hash join costs ~25 MiB per JOIN even on a few rows; the
    // CTE has several, and analytics queries inline it repeatedly (~330 MiB per query).
    await ingest([toolCall({ timestamp: at("07:00") })]);
    const ch = getClickHouse();
    const queryId = crypto.randomUUID();
    const rs = await ch.query({
      query: `WITH ${SESSIONS_CTE} SELECT count() AS n FROM sessions`,
      query_params: { projectId },
      query_id: queryId,
      format: "JSONEachRow",
    });
    expect(await rs.json()).toEqual([{ n: 1 }]);
    await ch.command({ query: "SYSTEM FLUSH LOGS" });
    const log = await ch.query({
      query: `SELECT memory_usage FROM system.query_log
              WHERE query_id = {queryId:String} AND type = 'QueryFinish'`,
      query_params: { queryId },
      format: "JSONEachRow",
    });
    const [row] = await log.json<{ memory_usage: string }>();
    expect(Number(row.memory_usage)).toBeLessThan(32 * 1024 * 1024);
  });

  it("timeline lists events in time order with intent hints", async () => {
    await ingest([
      toolCall({ timestamp: at("05:02"), tool_name: "b", intent_hint: "find flights", args: '{"q":1}' }),
      toolCall({ timestamp: at("05:00"), tool_name: "a" }),
    ]);
    const [s] = await list();
    const t = await getSessionTimeline({ projectId, sessionId: s.sessionId });
    expect(t?.events.map((e) => e.toolName)).toEqual(["a", "b"]);
    expect(t?.events[1]).toMatchObject({
      intentHint: "find flights",
      args: '{"q":1}',
      durationMs: 5,
      isError: false,
      timestamp: "2026-11-20T05:02:00.000Z",
    });
    expect(t?.events[0].intentHint).toBeNull();
    expect(t).toMatchObject({ sessionId: s.sessionId, toolCalls: 2 });
  });

  it("timeline returns null for unknown or invalid session ids", async () => {
    expect(await getSessionTimeline({ projectId, sessionId: "0123456789abcdef" })).toBeNull();
    expect(await getSessionTimeline({ projectId, sessionId: "x' OR 1=1 --" })).toBeNull();
    expect(await adjacentSessions({ projectId, sessionId: "nope!" })).toEqual({
      previousId: null,
      nextId: null,
    });
  });

  it("adjacentSessions returns previous and next for the same user across clients", async () => {
    await ingest([
      toolCall({ user_id: "u1", client: "claude", timestamp: at("06:00") }),
      toolCall({ user_id: "u1", client: "chatgpt", timestamp: at("08:00") }),
      toolCall({ user_id: "u1", client: "claude", timestamp: at("10:00") }),
      toolCall({ user_id: "u2", client: "claude", timestamp: at("09:00") }),
    ]);
    const s = (await list()).filter((x) => x.userId === "u1"); // newest first
    expect(s).toHaveLength(3);
    const [newest, middle, oldest] = s;
    expect(await adjacentSessions({ projectId, sessionId: middle.sessionId })).toEqual({
      previousId: oldest.sessionId,
      nextId: newest.sessionId,
    });
    expect(await adjacentSessions({ projectId, sessionId: oldest.sessionId })).toEqual({
      previousId: null,
      nextId: middle.sessionId,
    });
    expect(await adjacentSessions({ projectId, sessionId: newest.sessionId })).toEqual({
      previousId: middle.sessionId,
      nextId: null,
    });
  });

  it("anonymous actors from different MCP sessions are different actors", async () => {
    await ingest([
      toolCall({ anonymous_id: "anon_a", timestamp: at("07:00") }),
      toolCall({ anonymous_id: "anon_b", timestamp: at("07:01") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(2);
    expect(s.every((x) => x.userId === null)).toBe(true);
    expect(s.map((x) => x.actor).sort()).toEqual(["anon_a", "anon_b"]);
  });

  it("merges anonymous activity into the user's session once identified", async () => {
    await ingest([
      toolCall({ anonymous_id: "anon_x", timestamp: at("11:00") }),
      base({ type: "identify", traits: {}, anonymous_id: "anon_x", user_id: "u1", timestamp: at("11:02") }),
      toolCall({ anonymous_id: "anon_x", user_id: "u1", timestamp: at("11:05") }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ userId: "u1", actor: "u1", toolCalls: 2 });
  });

  it("joins a publishable widget_action (user_id stripped) to the identified user's session via the anon link", async () => {
    const pubKey = await createProjectKey(projectId, "publishable");
    await ingest([
      toolCall({ anonymous_id: "anon_x", timestamp: at("13:00") }),
      base({ type: "identify", traits: {}, anonymous_id: "anon_x", user_id: "u1", timestamp: at("13:01") }),
      toolCall({ anonymous_id: "anon_x", user_id: "u1", timestamp: at("13:02") }),
    ]);
    const w = widgetEvent("widget_action", { anonymous_id: "anon_x", user_id: "u1", timestamp: at("13:03") });
    const r = await handleIngest({
      authorization: `Bearer ${pubKey}`,
      bodyText: JSON.stringify({ schema_version: 1, events: [w] }),
      now: new Date(at("13:03")),
    });
    expect(r.body).toEqual({ accepted: 1, rejected: [] });
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ userId: "u1", actor: "u1", toolCalls: 2, uiActions: 1 });
    const t = await getSessionTimeline({ projectId, sessionId: s[0].sessionId });
    expect(t?.events.map((e) => e.type)).toEqual(["tool_call", "identify", "tool_call", "widget_action"]);
  });

  it("dedupes a retried future-dated event whose clamped timestamps differ", async () => {
    const e = toolCall({ timestamp: "2026-11-20T18:00:00Z" });
    await ingest([e], new Date("2026-11-20T12:00:00Z"));
    await ingest([e], new Date("2026-11-20T12:20:00Z"));
    const [s] = await list();
    expect(s.toolCalls).toBe(1);
    const t = await getSessionTimeline({ projectId, sessionId: s.sessionId });
    expect(t?.events).toHaveLength(1);
    // the first-received copy wins, so the kept timestamp is the first ingest's clamp
    expect(t?.events[0]?.timestamp).toBe("2026-11-20T12:00:00.000Z");
    expect(s.startedAt).toBe("2026-11-20T12:00:00.000Z");
  });

  it("listSessions respects [from, to) and paging", async () => {
    await ingest([
      toolCall({ anonymous_id: "a", timestamp: at("00:00") }),
      toolCall({ anonymous_id: "b", timestamp: at("12:00") }),
      toolCall({ anonymous_id: "c", timestamp: "2026-11-21T00:00:00Z" }),
    ]);
    const s = await list();
    expect(s.map((x) => x.actor)).toEqual(["b", "a"]);
    const page = await listSessions({ projectId, ...range, includeSynthetic: false, limit: 1, offset: 1 });
    expect(page.map((x) => x.actor)).toEqual(["a"]);
  });

  it("joins tool_calls without client info to their session_start's client", async () => {
    const t = { transport_session_id: "t1" };
    await ingest([
      base({ type: "session_start", client: "chatgpt", client_name: "ChatGPT", timestamp: at("00:00"), ...t }),
      toolCall({ client: "other", client_name: "", timestamp: at("00:01"), ...t }),
      toolCall({ client: "other", client_name: "", timestamp: at("00:02"), ...t }),
    ]);
    const s = await list();
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ client: "chatgpt", clientName: "ChatGPT", toolCalls: 2 });
  });

  it("does not recover a client from an empty transport_session_id", async () => {
    await ingest([
      base({ type: "session_start", client: "chatgpt", client_name: "ChatGPT", transport_session_id: "" }),
      toolCall({ client: "other", client_name: "", transport_session_id: "", timestamp: at("00:01") }),
    ]);
    expect(await list()).toHaveLength(2);
  });

  describe("session_intents labels", () => {
    async function label(firstEventId: string, o: Record<string, unknown> = {}) {
      await getClickHouse().insert({
        table: "session_intents",
        format: "JSONEachRow",
        values: [
          {
            project_id: projectId,
            first_event_id: firstEventId,
            session_id: "x",
            intent_id: "int_a",
            goal: "find a flight",
            confidence: 0.9,
            provisional: 0,
            last_event_ms: 0,
            classified_at: "2026-11-21 00:00:00.000",
            model: "m",
            ...o,
          },
        ],
      });
    }

    it("exposes first_event_id as the earliest event of the session", async () => {
      const late = crypto.randomUUID();
      const first = crypto.randomUUID();
      await ingest([
        toolCall({ event_id: late, timestamp: at("00:05") }),
        toolCall({ event_id: first, timestamp: at("00:00") }),
      ]);
      const rs = await getClickHouse().query({
        query: `WITH ${SESSIONS_CTE} SELECT first_event_id FROM sessions`,
        query_params: { projectId },
        format: "JSONEachRow",
      });
      expect(await rs.json()).toEqual([{ first_event_id: first }]);
    });

    it("joins a session_intents row by first_event_id and returns intentId/goal/provisional", async () => {
      const e1 = crypto.randomUUID();
      await ingest([toolCall({ event_id: e1, timestamp: at("00:00") })]);
      await label(e1, { provisional: 1 });
      const [s] = await list();
      expect(s).toMatchObject({ intentId: "int_a", goal: "find a flight", provisional: true });
    });

    it("keeps the label when an anonymous session's actor changes after identify (session_id changes, first_event_id doesn't)", async () => {
      const e1 = crypto.randomUUID();
      await ingest([toolCall({ event_id: e1, anonymous_id: "anon_x", timestamp: at("11:00") })]);
      const [before] = await list();
      await label(e1);
      await ingest([
        base({ type: "identify", traits: {}, anonymous_id: "anon_x", user_id: "u1", timestamp: at("11:02") }),
      ]);
      const [after] = await list();
      expect(after.sessionId).not.toBe(before.sessionId);
      expect(after).toMatchObject({ intentId: "int_a", goal: "find a flight" });
    });

    it("listSessions filters by intentIds and returns intentId/goal", async () => {
      const a = crypto.randomUUID();
      const b = crypto.randomUUID();
      await ingest([
        toolCall({ event_id: a, anonymous_id: "xa", timestamp: at("00:00") }),
        toolCall({ event_id: b, anonymous_id: "xb", timestamp: at("01:00") }),
        toolCall({ anonymous_id: "xc", timestamp: at("02:00") }),
      ]);
      await label(a, { intent_id: "int_a", goal: "ga" });
      await label(b, { intent_id: "int_b", goal: "gb" });
      const q = (intentIds?: string[]) =>
        listSessions({ projectId, ...range, includeSynthetic: true, ...(intentIds && { intentIds }) });
      expect(await q()).toHaveLength(3);
      expect(await q([])).toHaveLength(3);
      const only = await q(["int_a", "int_zzz"]);
      expect(only).toHaveLength(1);
      expect(only[0]).toMatchObject({ intentId: "int_a", goal: "ga" });
      expect(await q(["nope"])).toEqual([]);
    });

    it("returns intentId null for an unlabelled session", async () => {
      await ingest([toolCall({ timestamp: at("00:00") })]);
      const [s] = await list();
      expect(s).toMatchObject({ intentId: null, goal: null, provisional: false });
    });

    it("uses the latest classified_at row when a session was relabelled", async () => {
      const e1 = crypto.randomUUID();
      await ingest([toolCall({ event_id: e1, timestamp: at("00:00") })]);
      await label(e1, { intent_id: "int_old", goal: "old", classified_at: "2026-11-21 00:00:00.000" });
      await label(e1, { intent_id: "int_new", goal: "new", classified_at: "2026-11-22 00:00:00.000" });
      const s = await list();
      expect(s).toHaveLength(1);
      expect(s[0]).toMatchObject({ intentId: "int_new", goal: "new" });
    });
  });
});
