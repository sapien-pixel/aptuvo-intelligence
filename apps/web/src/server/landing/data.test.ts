import { describe, expect, it, vi } from "vitest";
import type { AnalyticsFilters } from "../analytics/filters";
import type { IntentStat } from "../analytics/intents";
import type { Overview } from "../analytics/overview";
import type { SessionSummary, SessionTimeline, TimelineEvent } from "../sessions/queries";
import { LANDING_SNAPSHOT, type LandingDeps, loadLandingData } from "./data";

const NOW = new Date("2026-11-29T12:00:00Z");

const stat = (i: number, sessions: number, trend: IntentStat["trend"]): IntentStat => ({
  intentId: `int_${i}`,
  label: `Intent ${i}`,
  description: "",
  sessions,
  prevSessions: 0,
  trend,
  success: null,
  madeUpId: null,
  converts: null,
});

const overview = (o: Partial<Overview> = {}): Overview => ({
  users: 0,
  sessions: 80,
  returningUsers: 0,
  medianSessionMs: null,
  errorRate: null,
  failureRate: null,
  daily: [],
  byClient: [],
  topTools: [
    { tool: "search_trips", calls: 400, errorRate: 0.02, p50Ms: 1, p95Ms: 2, flaggedRate: 0, known: { calls: 400, errorRate: 0.02 } },
    { tool: "get_trip_details", calls: 120, errorRate: 0.11, p50Ms: 1, p95Ms: 2, flaggedRate: 0, known: { calls: 120, errorRate: 0.11 } },
    { tool: "rare_tool", calls: 10, errorRate: 0.9, p50Ms: 1, p95Ms: 2, flaggedRate: 0, known: { calls: 10, errorRate: 0.9 } },
  ],
  ...o,
});

const ev = (o: Partial<TimelineEvent>): TimelineEvent => ({
  eventId: "e",
  type: "tool_call",
  timestamp: "2026-11-28T10:38:02.000Z",
  toolName: "search_trips",
  intentHint: null,
  args: null,
  durationMs: 100,
  isError: false,
  errorMessage: null,
  name: null,
  widgetId: null,
  action: null,
  properties: null,
  unknownTool: false,
  suspectFabricatedId: false,
  fabricatedArg: null,
  ...o,
});

const summary = { sessionId: "ses_1", actor: "anon_x1", client: "claude" } as SessionSummary;

const stats = Array.from({ length: 10 }, (_, i) => stat(i, 50 - i * 2, i === 3 ? 0.4 : i === 5 ? 0.1 : -0.2));

const deps = (o: Partial<LandingDeps> = {}): LandingDeps => ({
  getIntentStats: async () => stats,
  getOverview: async () => overview(),
  listSessions: async () => [summary],
  getSessionTimeline: async () =>
    ({
      ...summary,
      events: [
        ev({}),
        ev({ toolName: "get_trip_details", suspectFabricatedId: true, fabricatedArg: "trip_id", timestamp: "2026-11-28T10:38:31.000Z" }),
      ],
    }) as SessionTimeline,
  isSampleProject: async () => true,
  now: NOW,
  ...o,
});

describe("loadLandingData", () => {
  it("returns the snapshot when any query throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = deps({
      getOverview: async () => {
        throw new Error("clickhouse down");
      },
    });
    expect(await loadLandingData(d)).toBe(LANDING_SNAPSHOT);
  });

  it("returns the snapshot when the sample row is missing or not flagged is_sample", async () => {
    let queried = false;
    const d = deps({
      isSampleProject: async () => false,
      getIntentStats: async () => {
        queried = true;
        return stats;
      },
    });
    expect(await loadLandingData(d)).toBe(LANDING_SNAPSHOT);
    expect(queried).toBe(false);
  });

  it("snapshot is consistent: 30-day, one hot at +73", () => {
    // Only observed numbers: counts, rounded shares and trends as read; the total is their sum.
    expect(LANDING_SNAPSHOT.total).toEqual({ of: "listed-intents", sessions: 692 });
    expect(LANDING_SNAPSHOT.intents.map((i) => i.share)).toEqual([0.15, 0.13, 0.11, 0.11, 0.1, 0.09, 0.08]);
    expect(LANDING_SNAPSHOT.failingTool).toBeNull();
    expect(LANDING_SNAPSHOT.intents.filter((i) => i.hot).map((i) => i.trendPct)).toEqual([73]);
    expect(LANDING_SNAPSHOT.flaggedSession).toMatchObject({ id: null, actor: "anon_be09" });
  });

  it("returns the snapshot when fewer than 20 sessions are labelled", async () => {
    const d = deps({ getIntentStats: async () => [stat(0, 19, 0.1)] });
    expect(await loadLandingData(d)).toBe(LANDING_SNAPSHOT);
  });

  it("builds live data: top 8 by sessions, exactly one hot", async () => {
    const data = await loadLandingData(deps());
    expect(data.source).toBe("live");
    expect(data.intents).toHaveLength(8);
    const counts = data.intents.map((i) => i.sessions);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(data.intents.filter((i) => i.hot).map((i) => i.label)).toEqual(["Intent 3"]);
    expect(data.intents[3]?.trendPct).toBe(40);
    expect(data.total).toEqual({ of: "all-labelled", sessions: stats.reduce((n, s) => n + s.sessions, 0) });
    expect(data.failingTool).toEqual({ name: "get_trip_details", errorRate: 0.11 });
    expect(data.flaggedSession).toMatchObject({ id: "ses_1", actor: "anon_x1" });
    expect(data.flaggedSession?.client).toBe("Claude");
    expect(data.flaggedSession?.events[1]).toMatchObject({ label: "get_trip_details", detail: "trip_id", flag: "made-up-id" });
  });

  it("has no hot intent when nothing grows", async () => {
    const data = await loadLandingData(deps({ getIntentStats: async () => stats.map((s) => ({ ...s, trend: "new" as const })) }));
    expect(data.intents.some((i) => i.hot)).toBe(false);
    expect(data.intents[0]?.trendPct).toBeNull();
  });

  it("pins the sample project and the 30d window in every query", async () => {
    const calls: { dep: string; f: AnalyticsFilters | { projectId: string } }[] = [];
    const rec = <T,>(dep: string, v: T) => async (f: AnalyticsFilters | { projectId: string }) => {
      calls.push({ dep, f });
      return v;
    };
    const base = deps();
    await loadLandingData({
      ...base,
      getIntentStats: rec("stats", stats) as LandingDeps["getIntentStats"],
      getOverview: rec("overview", overview()) as LandingDeps["getOverview"],
      listSessions: rec("list", [summary]) as LandingDeps["listSessions"],
      getSessionTimeline: rec("timeline", await base.getSessionTimeline({ projectId: "x", sessionId: "y" })) as LandingDeps["getSessionTimeline"],
    });
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.f.projectId).toBe("prj_sample");
    const o30 = calls.find((c) => c.dep === "overview")?.f as AnalyticsFilters;
    const stat30 = calls.find((c) => c.dep === "stats")?.f as AnalyticsFilters;
    expect(stat30.from.toISOString()).toBe("2026-10-31T00:00:00.000Z");
    expect(o30.from).toEqual(stat30.from);
  });

  it("share is a fraction of all labelled sessions", async () => {
    const data = await loadLandingData(deps());
    expect(data.intents[0]?.share).toBeCloseTo(50 / data.total.sessions);
  });

  it("a failing flagged-session lookup gives null while the rest stays live", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const o of [
      { listSessions: async () => { throw new Error("x"); } },
      { getSessionTimeline: async () => { throw new Error("x"); } },
    ] as Partial<LandingDeps>[]) {
      const data = await loadLandingData(deps(o));
      expect(data.source).toBe("live");
      expect(data.flaggedSession).toBeNull();
      expect(data.intents).toHaveLength(8);
    }
    quiet.mockRestore();
  });

  it("caps timeline events at 8 and keeps the flagged one", async () => {
    const events = Array.from({ length: 30 }, (_, i) =>
      ev({ eventId: `e${i}`, toolName: `t${i}`, suspectFabricatedId: i === 25, fabricatedArg: i === 25 ? "trip_id" : null }),
    );
    const data = await loadLandingData(deps({ getSessionTimeline: async () => ({ ...summary, events }) as SessionTimeline }));
    const out = data.flaggedSession?.events ?? [];
    expect(out.length).toBeLessThanOrEqual(8);
    expect(out.some((e) => e.flag === "made-up-id")).toBe(true);
  });

  it("keeps the rest live when there is no flagged session", async () => {
    const data = await loadLandingData(deps({ listSessions: async () => [] }));
    expect(data.source).toBe("live");
    expect(data.flaggedSession).toBeNull();
    expect(data.intents).toHaveLength(8);
  });

  it("ignores tools with fewer than 50 calls", async () => {
    const data = await loadLandingData(deps({ getOverview: async () => overview({ topTools: [overview().topTools[2]!] }) }));
    expect(data.failingTool).toBeNull();
  });

  it("never names a tool the app does not register, and ignores unknown-tool errors", async () => {
    const tool = (name: string, calls: number, errorRate: number, known: { calls: number; errorRate: number | null }) => ({
      tool: name, calls, errorRate, p50Ms: 1, p95Ms: 2, flaggedRate: 0, known,
    });
    const ghost = tool("get_weather", 300, 1, { calls: 0, errorRate: null });
    const real = tool("save_itinerary", 200, 0.5, { calls: 120, errorRate: 0.1 });
    const load = (topTools: Overview["topTools"]) => loadLandingData(deps({ getOverview: async () => overview({ topTools }) }));
    expect((await load([ghost, real])).failingTool).toEqual({ name: "save_itinerary", errorRate: 0.1 });
    expect((await load([ghost])).failingTool).toBeNull();
    expect((await load([tool("fine", 100, 0, { calls: 100, errorRate: 0 })])).failingTool).toBeNull();
  });

  it("replays tool calls only, and never an argument value", async () => {
    const events = [
      ev({ type: "session_start", toolName: null }),
      ev({ type: "identify", toolName: null }),
      ev({ toolName: "search_trips", args: '{"query":"secret words"}' }),
      ev({ type: "widget_view", toolName: null, durationMs: null }),
      ev({ type: "widget_action", toolName: null, action: "trip_opened", durationMs: null }),
      ev({ toolName: "save_itinerary", isError: true }),
      ev({ toolName: "get_trip_details", args: '{"trip_id":"trp_9999"}', suspectFabricatedId: true, fabricatedArg: "trip_id" }),
    ];
    const data = await loadLandingData(deps({ getSessionTimeline: async () => ({ ...summary, events }) as SessionTimeline }));
    const shown = data.flaggedSession?.events ?? [];
    expect(shown.map((e) => e.label)).toEqual(["search_trips", "save_itinerary", "get_trip_details"]);
    expect(shown[1]?.flag).toBe("error");
    expect(shown[2]?.detail).toBe("trip_id");
    expect(JSON.stringify(shown)).not.toMatch(/secret words|trp_9999|trip_opened/);
  });

  it("knows when the sample has more intents than are listed", async () => {
    expect((await loadLandingData(deps())).moreIntents).toBe(true); // 10 stats, 8 listed
    expect((await loadLandingData(deps({ getIntentStats: async () => stats.slice(0, 8) }))).moreIntents).toBe(false);
  });
});
