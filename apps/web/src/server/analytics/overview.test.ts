import type { ClientKind } from "@tributary/schema";
import { beforeEach, describe, expect, it } from "vitest";
import type { AnalyticsFilters } from "./filters";
import { getOverview } from "./overview";
import { ev, newProject, toolCall } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("overview-test"));
});

// Range: 7 UTC days, 2026-11-15 .. 2026-11-21.
const filters = (o: Partial<AnalyticsFilters> = {}): AnalyticsFilters => ({
  projectId,
  from: new Date("2026-11-15T00:00:00Z"),
  to: new Date("2026-11-22T00:00:00Z"),
  client: "all",
  includeSynthetic: true,
  ...o,
});
const DAYS = ["15", "16", "17", "18", "19", "20", "21"].map((d) => `2026-11-${d}`);
const u = (id: string) => ({ user_id: id, anonymous_id: `anon_${id}` });

describe("getOverview", () => {
  it("overview counts users, sessions and returning users on a hand-built fixture", async () => {
    await ingest([
      // u1: sessions on two UTC days -> returning.
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:10:00Z", is_error: true }),
      toolCall({ ...u("u1"), timestamp: "2026-11-18T10:00:00Z" }),
      // u2: two sessions on one day -> not returning.
      toolCall({ ...u("u2"), timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ ...u("u2"), timestamp: "2026-11-17T10:20:00Z" }),
      toolCall({ ...u("u2"), timestamp: "2026-11-17T14:00:00Z" }),
      // anonymous actor: never returning.
      toolCall({ anonymous_id: "a3", timestamp: "2026-11-19T10:00:00Z" }),
      toolCall({ anonymous_id: "a3", timestamp: "2026-11-19T10:05:00Z" }),
    ]);
    const o = await getOverview(filters());
    expect(o).toMatchObject({
      users: 3,
      sessions: 5,
      returningUsers: 1,
      medianSessionMs: 5 * 60_000, // durations 0, 0, 5m, 10m, 20m
      errorRate: 1 / 8,
      failureRate: 0,
    });
    expect(o.byClient).toEqual([
      { client: "chatgpt", sessions: 0 },
      { client: "claude", sessions: 5 },
      { client: "other", sessions: 0 },
    ]);
    expect(o.daily.map((d) => [d.day, d.sessions, d.users])).toEqual([
      [DAYS[0], 0, 0],
      [DAYS[1], 1, 1],
      [DAYS[2], 2, 1],
      [DAYS[3], 1, 1],
      [DAYS[4], 1, 1],
      [DAYS[5], 0, 0],
      [DAYS[6], 0, 0],
    ]);
  });

  it("returning user requires two distinct UTC days (two sessions on one day don't count)", async () => {
    await ingest([
      // Same UTC day, 23h apart: two sessions, not returning.
      toolCall({ ...u("same_day"), timestamp: "2026-11-17T00:10:00Z" }),
      toolCall({ ...u("same_day"), timestamp: "2026-11-17T23:50:00Z" }),
      // Earlier session before the range counts as the earlier day.
      toolCall({ ...u("from_before"), timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ ...u("from_before"), timestamp: "2026-11-17T10:00:00Z" }),
      // Only active before the range: not counted at all.
      toolCall({ ...u("old"), timestamp: "2026-11-08T10:00:00Z" }),
      toolCall({ ...u("old"), timestamp: "2026-11-10T10:00:00Z" }),
      // In-range session is the earlier one; the later one is after the range.
      toolCall({ ...u("later"), timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ ...u("later"), timestamp: "2026-11-23T10:00:00Z" }),
    ]);
    const o = await getOverview(filters());
    expect(o.returningUsers).toBe(1);
    expect(o.users).toBe(3);
    expect(o.sessions).toBe(4);
  });

  it("client filter narrows every overview number", async () => {
    await ingest([
      toolCall({ ...u("u1"), client: "chatgpt", tool_name: "gpt_tool", timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ ...u("u1"), client: "chatgpt", tool_name: "gpt_tool", timestamp: "2026-11-18T10:00:00Z" }),
      toolCall({ ...u("u2"), tool_name: "claude_tool", timestamp: "2026-11-16T10:00:00Z", is_error: true }),
      toolCall({ ...u("u2"), tool_name: "claude_tool", timestamp: "2026-11-18T10:00:00Z", unknown_tool: true }),
      toolCall({ anonymous_id: "a3", client: "other", timestamp: "2026-11-17T10:00:00Z" }),
    ]);
    const all = await getOverview(filters());
    expect(all).toMatchObject({ users: 3, sessions: 5, returningUsers: 2 });

    const o = await getOverview(filters({ client: "chatgpt" as ClientKind }));
    expect(o).toMatchObject({
      users: 1,
      sessions: 2,
      returningUsers: 1,
      errorRate: 0,
      failureRate: 0,
    });
    expect(o.byClient).toEqual([
      { client: "chatgpt", sessions: 2 },
      { client: "claude", sessions: 0 },
      { client: "other", sessions: 0 },
    ]);
    expect(o.topTools.map((t) => t.tool)).toEqual(["gpt_tool"]);
    expect(o.daily.reduce((n, d) => n + d.sessions, 0)).toBe(2);
  });

  it("synthetic off excludes synthetic sessions", async () => {
    await ingest([
      toolCall({ anonymous_id: "real", timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ anonymous_id: "sim", is_synthetic: true, timestamp: "2026-11-16T10:00:00Z" }),
    ]);
    expect(await getOverview(filters())).toMatchObject({ users: 2, sessions: 2 });
    const o = await getOverview(filters({ includeSynthetic: false }));
    expect(o).toMatchObject({ users: 1, sessions: 1 });
    expect(o.topTools[0].calls).toBe(1);
  });

  it("failureRate = sessions with a flagged call / sessions", async () => {
    await ingest([
      toolCall({ anonymous_id: "a1", timestamp: "2026-11-16T10:00:00Z", unknown_tool: true }),
      toolCall({ anonymous_id: "a1", timestamp: "2026-11-16T10:01:00Z", unknown_tool: true }),
      toolCall({
        anonymous_id: "a2",
        timestamp: "2026-11-16T10:00:00Z",
        suspect_fabricated_id: true,
        fabricated_arg: "trip_id",
      }),
      toolCall({ anonymous_id: "a3", timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ anonymous_id: "a4", timestamp: "2026-11-16T10:00:00Z", is_error: true }),
    ]);
    expect((await getOverview(filters())).failureRate).toBe(2 / 4);
  });

  it("topTools reports calls, error rate, p50/p95 duration and flagged rate", async () => {
    await ingest([
      toolCall({ anonymous_id: "a1", tool_name: "search", duration_ms: 100, timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ anonymous_id: "a1", tool_name: "search", duration_ms: 200, timestamp: "2026-11-16T10:01:00Z", is_error: true }),
      toolCall({ anonymous_id: "a1", tool_name: "search", duration_ms: 300, timestamp: "2026-11-16T10:02:00Z", suspect_fabricated_id: true }),
      toolCall({ anonymous_id: "a2", tool_name: "search", duration_ms: 400, timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ anonymous_id: "a2", tool_name: "details", duration_ms: 50, timestamp: "2026-11-17T10:01:00Z" }),
      // Outside the range: ignored.
      toolCall({ anonymous_id: "a2", tool_name: "search", duration_ms: 9000, timestamp: "2026-11-10T10:00:00Z" }),
    ]);
    const { topTools } = await getOverview(filters());
    expect(topTools).toEqual([
      { tool: "search", calls: 4, errorRate: 0.25, p50Ms: 250, p95Ms: 385, flaggedRate: 0.25, known: { calls: 4, errorRate: 0.25 } },
      { tool: "details", calls: 1, errorRate: 0, p50Ms: 50, p95Ms: 50, flaggedRate: 0, known: { calls: 1, errorRate: 0 } },
    ]);
  });

  it("topTools.known leaves out calls flagged unknown-tool", async () => {
    const at = (m: number) => `2026-11-16T10:0${m}:00Z`;
    await ingest([
      toolCall({ anonymous_id: "a1", tool_name: "ghost", timestamp: at(0), is_error: true, unknown_tool: true }),
      toolCall({ anonymous_id: "a1", tool_name: "mixed", timestamp: at(1), is_error: true, unknown_tool: true }),
      toolCall({ anonymous_id: "a1", tool_name: "mixed", timestamp: at(2), is_error: true }),
      toolCall({ anonymous_id: "a1", tool_name: "mixed", timestamp: at(3) }),
    ]);
    const { topTools } = await getOverview(filters());
    const known = Object.fromEntries(topTools.map((t) => [t.tool, t.known]));
    expect(known).toEqual({ ghost: { calls: 0, errorRate: null }, mixed: { calls: 2, errorRate: 0.5 } });
  });

  it("topTools keeps the 10 most-called tools", async () => {
    const events = Array.from({ length: 12 }, (_, i) =>
      Array.from({ length: i + 1 }, (_, k) =>
        toolCall({ anonymous_id: "a1", tool_name: `t${i}`, timestamp: `2026-11-16T10:${String(k).padStart(2, "0")}:00Z` }),
      ),
    ).flat();
    await ingest(events);
    const { topTools } = await getOverview(filters());
    expect(topTools.map((t) => t.tool)).toEqual(["t11", "t10", "t9", "t8", "t7", "t6", "t5", "t4", "t3", "t2"]);
  });

  it("daily buckets are UTC and zero-filled; 23:59:59Z and 00:00:00Z land on different days", async () => {
    await ingest([
      toolCall({ anonymous_id: "late", timestamp: "2026-11-17T23:59:59Z" }),
      toolCall({ anonymous_id: "early", timestamp: "2026-11-18T00:00:00Z" }),
    ]);
    const { daily } = await getOverview(filters());
    expect(daily).toEqual(
      DAYS.map((day) => ({
        day,
        sessions: day === "2026-11-17" || day === "2026-11-18" ? 1 : 0,
        users: day === "2026-11-17" || day === "2026-11-18" ? 1 : 0,
        failed: 0,
      })),
    );
  });

  it("empty project returns zeros and null rates, never NaN", async () => {
    const o = await getOverview(filters());
    expect(o).toEqual({
      users: 0,
      sessions: 0,
      returningUsers: 0,
      medianSessionMs: null,
      errorRate: null,
      failureRate: null,
      daily: DAYS.map((day) => ({ day, sessions: 0, users: 0, failed: 0 })),
      byClient: [
        { client: "chatgpt", sessions: 0 },
        { client: "claude", sessions: 0 },
        { client: "other", sessions: 0 },
      ],
      topTools: [],
    });
  });

  it("a session with no tool calls gives a null error rate", async () => {
    await ingest([ev({ type: "session_start", anonymous_id: "a1", timestamp: "2026-11-16T10:00:00Z" })]);
    const o = await getOverview(filters());
    expect(o).toMatchObject({ sessions: 1, errorRate: null, failureRate: 0, medianSessionMs: 0 });
  });

  it("daily.failed counts flagged sessions per UTC day, zero-filled", async () => {
    await ingest([
      toolCall({ ...u("f1"), timestamp: "2026-11-15T10:00:00Z", unknown_tool: true }),
      toolCall({ ...u("f2"), timestamp: "2026-11-15T12:00:00Z" }),
    ]);
    const o = await getOverview(filters({ to: new Date("2026-11-17T00:00:00Z") }));
    expect(o.daily.map((d) => [d.sessions, d.failed])).toEqual([
      [2, 1],
      [0, 0],
    ]);
  });
});
