import { eq } from "drizzle-orm";
import { cacheLife } from "next/cache";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { type AnalyticsFilters, parseFilters } from "../analytics/filters";
import { getIntentStats } from "../analytics/intents";
import { getOverview } from "../analytics/overview";
import { SAMPLE_PROJECT_ID } from "../sample/public";
import { getSessionTimeline, listSessions, type TimelineEvent } from "../sessions/queries";

export type LandingIntent = { label: string; sessions: number; share: number; trendPct: number | null; hot: boolean };
export type LandingEvent = {
  time: string;
  label: string;
  detail: string | null;
  durationMs: number | null;
  flag: "made-up-id" | "error" | null;
};
export type LandingData = {
  /** Top 8 by sessions over 30 days; `share` is a fraction of all labelled sessions. */
  intents: LandingIntent[];
  /** The sample has more intents than `intents` lists. */
  moreIntents: boolean;
  /**
   * 30-day session count, and what it covers: every labelled session (live), or only the sessions in
   * `intents` (snapshot, where the full total was never observed).
   */
  total: { of: "all-labelled" | "listed-intents"; sessions: number };
  /** Highest error-rate tool with at least 50 calls over 30 days, calls to unknown tools left out; `errorRate` is a 0..1 fraction. */
  failingTool: { name: string; errorRate: number } | null;
  /** Most recent session with a suspected made-up ID, at most 8 tool calls. `actor` is the display label; `id` is the session id for deep links (null in the snapshot). */
  flaggedSession: { id: string | null; actor: string; client: string; events: LandingEvent[] } | null;
  source: "live" | "snapshot";
};

const MIN_LABELLED = 20;
const MIN_TOOL_CALLS = 50;
const MAX_INTENTS = 8;
const MAX_EVENTS = 8;

/** Label, sessions, rounded share and trend, as observed on the production sample. */
const SNAPSHOT_INTENTS: [string, number, number, number][] = [
  ["Find a budget-friendly trip", 133, 0.15, 13],
  ["Replace a cancelled trip", 116, 0.13, 53],
  ["Book or save a trip itinerary", 98, 0.11, 11],
  ["Build a packing list from itinerary", 97, 0.11, 73],
  ["Compare hotel locations near an event", 91, 0.1, 28],
  ["Reopen a saved trip by ID", 81, 0.09, 40],
  ["Plan a group trip for friends or family", 76, 0.08, 36],
];

/**
 * Frozen 30-day values, shown when the live sample is unreachable, not a sample, or too thin. Only
 * observed numbers; the replay is an invented example and the page says so (`id` is null).
 */
export const LANDING_SNAPSHOT: LandingData = {
  intents: SNAPSHOT_INTENTS.map(([label, sessions, share, trendPct]) => ({
    label,
    sessions,
    share,
    trendPct,
    hot: label === "Build a packing list from itinerary",
  })),
  moreIntents: true, // the observed shares add up to 77%
  total: { of: "listed-intents", sessions: SNAPSHOT_INTENTS.reduce((n, [, sessions]) => n + sessions, 0) },
  failingTool: null,
  flaggedSession: {
    id: null,
    actor: "anon_be09",
    client: "Claude",
    events: [
      { time: "10:38:02", label: "search_trips", detail: null, durationMs: 737, flag: null },
      { time: "10:38:09", label: "get_trip_details", detail: null, durationMs: 249, flag: null },
      { time: "10:38:31", label: "get_trip_details", detail: "trip_id", durationMs: null, flag: "made-up-id" },
      { time: "10:38:40", label: "get_trip_details", detail: null, durationMs: 231, flag: "error" },
    ],
  },
  source: "snapshot",
};

export type LandingDeps = {
  getIntentStats: typeof getIntentStats;
  getOverview: typeof getOverview;
  listSessions: typeof listSessions;
  getSessionTimeline: typeof getSessionTimeline;
  /** True only when the sample project's row exists and has `is_sample = true`. */
  isSampleProject: () => Promise<boolean>;
  now?: Date;
};

async function isSampleProject(): Promise<boolean> {
  const [row] = await getDb()
    .select({ isSample: projects.isSample })
    .from(projects)
    .where(eq(projects.id, SAMPLE_PROJECT_ID))
    .limit(1);
  return row?.isSample === true;
}

const liveDeps: LandingDeps = { getIntentStats, getOverview, listSessions, getSessionTimeline, isSampleProject };

const clientName = (c: string) => (c === "chatgpt" ? "ChatGPT" : c === "claude" ? "Claude" : "Other");

function toLandingEvent(e: TimelineEvent): LandingEvent {
  const flag = e.suspectFabricatedId ? "made-up-id" : e.isError ? "error" : null;
  // Only the flagged argument's name is shown, never a value: args can hold user text.
  return {
    time: e.timestamp.slice(11, 19),
    label: e.toolName ?? "tool call",
    detail: e.suspectFabricatedId ? e.fabricatedArg : null,
    durationMs: e.suspectFabricatedId ? null : e.durationMs,
    flag,
  };
}

/** Up to 8 tool calls, windowed so the first flagged one is always included. */
function windowEvents(events: TimelineEvent[]): TimelineEvent[] {
  const at = events.findIndex((e) => e.suspectFabricatedId);
  const start = Math.max(0, Math.min(at - 3, events.length - MAX_EVENTS));
  return events.slice(start, start + MAX_EVENTS);
}

/** The one field with its own fallback: any failure here yields null and the rest stays live. */
async function loadFlaggedSession(d: LandingDeps, f30: AnalyticsFilters): Promise<LandingData["flaggedSession"]> {
  try {
    const [hit] = await d.listSessions({ ...f30, flag: "fabricated", limit: 1 });
    if (!hit) return null;
    const timeline = await d.getSessionTimeline({ projectId: SAMPLE_PROJECT_ID, sessionId: hit.sessionId });
    if (!timeline) return null;
    return {
      id: timeline.sessionId,
      actor: timeline.actor,
      client: clientName(timeline.client),
      events: windowEvents(timeline.events.filter((e) => e.type === "tool_call")).map(toLandingEvent),
    };
  } catch (e) {
    console.error("landing flagged session failed", e);
    return null;
  }
}

async function liveData(d: LandingDeps): Promise<LandingData> {
  if (!(await d.isSampleProject())) return LANDING_SNAPSHOT;
  const now = d.now ?? new Date();
  const f30: AnalyticsFilters = parseFilters(SAMPLE_PROJECT_ID, { days: "30", synthetic: "1" }, now);

  const [stats, overview] = await Promise.all([d.getIntentStats(f30, null), d.getOverview(f30)]);

  const labelledSessions30d = stats.reduce((n, s) => n + s.sessions, 0);
  if (labelledSessions30d < MIN_LABELLED) return LANDING_SNAPSHOT;

  const top = stats.slice().sort((a, b) => b.sessions - a.sessions).slice(0, MAX_INTENTS);
  const trendPct = (t: number | "new" | null) => (typeof t === "number" ? Math.round(t * 100) : null);
  const hotLabel = top.reduce<{ label: string; pct: number } | null>((best, s) => {
    const pct = trendPct(s.trend);
    return pct !== null && pct > 0 && (!best || pct > best.pct) ? { label: s.label, pct } : best;
  }, null)?.label;
  const intents = top.map((s) => ({
    label: s.label,
    sessions: s.sessions,
    share: s.sessions / labelledSessions30d,
    trendPct: trendPct(s.trend),
    hot: s.label === hotLabel,
  }));

  const failing = overview.topTools.reduce<LandingData["failingTool"]>((worst, { tool, known }) => {
    const errorRate = known.calls >= MIN_TOOL_CALLS ? (known.errorRate ?? 0) : 0;
    return errorRate > (worst?.errorRate ?? 0) ? { name: tool, errorRate } : worst;
  }, null);

  const flaggedSession = await loadFlaggedSession(d, f30);

  return {
    intents,
    moreIntents: stats.length > MAX_INTENTS,
    total: { of: "all-labelled", sessions: labelledSessions30d },
    failingTool: failing,
    flaggedSession,
    source: "live",
  };
}

/** Uncached core. Never throws: any failure (logged) yields `LANDING_SNAPSHOT`. */
export async function loadLandingData(deps: LandingDeps = liveDeps): Promise<LandingData> {
  try {
    return await liveData(deps);
  } catch (e) {
    console.error("landing data failed", e);
    return LANDING_SNAPSHOT;
  }
}

/**
 * The landing page's data. Never throws: Next fails the whole build (or page render) when a `'use cache'` function throws while
 * prerendering, even if the caller catches it. A failure is kept only about a minute, then retried,
 * so an outage never freezes the snapshot for hours. Thin data and non-sample are ordinary results.
 */
export async function getLandingData(): Promise<LandingData> {
  "use cache";
  try {
    const data = await liveData(liveDeps);
    cacheLife("hours");
    return data;
  } catch (e) {
    console.error("landing data failed", e);
    // `expire` stays above 5 minutes: below that, Next drops the result from the prerender.
    cacheLife({ stale: 60, revalidate: 60, expire: 3600 });
    return LANDING_SNAPSHOT;
  }
}
