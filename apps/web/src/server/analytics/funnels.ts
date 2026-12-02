import type { ClientKind } from "@tributary/schema";
import { z } from "zod";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { type AnalyticsFilters, filterParams, sessionFilterSql } from "./filters";
import { TRACKS_CTE } from "./tracks";

const value = z.string().min(1).max(128);

export const FunnelStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tool"), tool: value }),
  z.strictObject({ kind: z.literal("widget"), widgetId: value, action: value }),
  z.strictObject({ kind: z.literal("track"), name: value }),
]);
export type FunnelStep = z.infer<typeof FunnelStepSchema>;

export const FUNNEL_MAX_STEPS = 8;

export const FunnelDefSchema = z.object({
  name: z.string().trim().min(1).max(80),
  steps: z.array(FunnelStepSchema).min(2).max(FUNNEL_MAX_STEPS),
  windowKind: z.enum(["session", "user"]).default("session"),
  windowDays: z.number().int().min(1).max(30).default(7),
});
export type FunnelDef = z.infer<typeof FunnelDefSchema>;

export type FunnelResult = {
  steps: {
    label: string;
    count: number;
    fromPrev: number | null;
    fromFirst: number | null;
    flaggedRate: number | null;
  }[];
  byClient: { client: ClientKind; counts: number[] }[];
  /** Raw intent ids ('' = not yet labelled); the page folds merged intents. */
  byIntent: { intentId: string; counts: number[] }[];
  /**
   * Per step i (0 for step 1): units that reached step i - 1 but not step i and had an errored or
   * flagged tool call among their funnel events.
   */
  droppedWithIssues: number[];
};

const CLIENTS: ClientKind[] = ["chatgpt", "claude", "other"];
const DAY_MS = 86_400_000;
const OPTIONS_DAYS = 90;
const OPTIONS_LIMIT = 500;

export function stepLabel(s: FunnelStep): string {
  if (s.kind === "tool") return s.tool;
  if (s.kind === "widget") return `${s.widgetId}: ${s.action}`;
  return s.name;
}

/** SQL condition over `funnel_events` rows for step i, plus its parameters. Values are never interpolated. */
function stepCondition(s: FunnelStep, i: number): { sql: string; params: Record<string, string> } {
  if (s.kind === "tool") {
    return { sql: `(type = 'tool_call' AND tool_name = {s${i}_tool:String})`, params: { [`s${i}_tool`]: s.tool } };
  }
  if (s.kind === "widget") {
    return {
      sql: `(type = 'widget_action' AND widget_id = {s${i}_widget:String} AND action = {s${i}_action:String})`,
      params: { [`s${i}_widget`]: s.widgetId, [`s${i}_action`]: s.action },
    };
  }
  return { sql: `(type = 'track' AND name = {s${i}_name:String})`, params: { [`s${i}_name`]: s.name } };
}

/**
 * Rows the funnel runs over (`funnel_events`: unit, client, ts, type, tool_name, widget_id, action,
 * name, flagged, is_event). Events and tracks are unioned first and joined to `sessions` once:
 * every extra reference to `sessions` re-runs the sessionization, which dominates query time.
 *
 * - session window: unit = session passing the filters; its events plus the tracks placed in it.
 * - A unit's intent is that of the session holding its step-1 event (for a track, the session it is
 *   credited to); an intent filter keeps units whose intent is one of those (user window: the step-1 session decides,
 *   its other events stay in) or, in the session window, events of sessions with those intents.
 * - user window: unit = identified user; events of that user's sessions passing the filters, plus
 *   the user's tracks in the range, each credited to the client of its attributed session
 *   (unattributed tracks have client '' and drop out when a client filter is set). Users with no
 *   event row (tracks only) are dropped by the `HAVING` in runFunnel.
 */
/** sessionFilterSql without the intent clause: user-window units are filtered by intent per unit. */
const userRowFilterSql = `started_ms >= {fromMs:Int64} AND started_ms < {toMs:Int64}
  AND ({client:String} = 'all' OR client = {client:String})
  AND ({includeSynthetic:Bool} OR NOT is_synthetic)`;

function eventsCte(windowKind: FunnelDef["windowKind"]): string {
  const eventRows = `
    SELECT session_id AS sid, '' AS track_user, toUnixTimestamp64Milli(timestamp) AS ts, type AS kind,
           tool_name AS tool, widget_id AS widget, ifNull(action, '') AS act, '' AS track_name,
           unknown_tool OR suspect_fabricated_id AS is_flagged, false AS track_synthetic, true AS is_event,
           type = 'tool_call' AND (is_error OR unknown_tool OR suspect_fabricated_id) AS is_issue
    FROM sessionized`;
  const trackRows = (sid: string) => `
    SELECT ${sid}, assumeNotNull(user_id), ts_ms, 'track', '', '', '', name, false, is_synthetic, false, false
    FROM placed_tracks`;
  const cols = `x.ts AS ts, x.kind AS type, x.tool AS tool_name, x.widget AS widget_id, x.act AS action,
           x.track_name AS name, x.is_flagged AS flagged, x.is_event AS is_event, x.is_issue AS issue`;

  if (windowKind === "session") {
    return `
funnel_events AS (
  SELECT s.session_id AS unit, s.client AS client, s.intent_id AS intent, ${cols}
  FROM (${eventRows}
    UNION ALL ${trackRows("assumeNotNull(session_id)")} WHERE session_id IS NOT NULL
  ) AS x
  INNER JOIN sessions AS s ON s.session_id = x.sid
  WHERE ${sessionFilterSql}
)`;
  }
  return `
funnel_events AS (
  SELECT assumeNotNull(if(x.is_event, s.user_id, x.track_user)) AS unit, s.client AS client, s.intent_id AS intent, ${cols}
  FROM (${eventRows}
    UNION ALL ${trackRows("ifNull(attributed_session_id, '')")} WHERE user_id IS NOT NULL
  ) AS x
  LEFT JOIN sessions AS s ON s.session_id = x.sid
  WHERE if(x.is_event,
           s.user_id IS NOT NULL AND ${userRowFilterSql},
           x.ts >= {fromMs:Int64} AND x.ts < {toMs:Int64}
             AND ({includeSynthetic:Bool} OR NOT x.track_synthetic)
             AND ({client:String} = 'all' OR s.client = {client:String}))
)`;
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

/**
 * Ordered funnel via ClickHouse `windowFunnel`: a unit reaches step k when steps 1..k occur in
 * order within the window from step 1 (one day for the session window, `windowDays` days for the
 * user window). Each event row is counted twice via ARRAY JOIN: once in the 'all' bucket and once
 * in its client's bucket, so a user's per-client level counts only that client's activity (the same
 * number the client filter gives). `fmask` bit k is set when the unit made a flagged call matching
 * step k; `has_issue` is set when it made an errored or flagged tool call. ClickHouse returns one
 * row per (bucket, level, fmask, intent, has_issue) with its unit count; the sums happen
 * here, since every extra aggregate in that query costs noticeably more than the arithmetic.
 */
export async function runFunnel(f: AnalyticsFilters, def: FunnelDef): Promise<FunnelResult> {
  const conds = def.steps.map(stepCondition);
  const windowDays = def.windowKind === "session" ? 1 : def.windowDays;
  // A validated integer (FunnelDefSchema), not user text: the aggregate's parameter must be a literal.
  const windowMs = Math.trunc(windowDays) * DAY_MS;
  const mask = conds.map((c, i) => `toUInt16(${c.sql}) * ${1 << i}`).join(" + ");

  const rows = await run<{
    bucket: string;
    level: number;
    fmask: number;
    intent: string;
    issue: number | boolean;
    units: string | number;
  }>(
    `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}, ${eventsCte(def.windowKind)}
     SELECT bucket, level, fmask, unit_intent AS intent, has_issue AS issue, count() AS units
     FROM (
       SELECT unit, bucket, argMinIf(intent, ts, ${conds[0].sql}) AS unit_intent,
              windowFunnel(${windowMs})(toUInt64(ts), ${conds.map((c) => c.sql).join(", ")}) AS level,
              groupBitOr(if(flagged, ${mask}, 0)) AS fmask,
              max(issue) AS has_issue
       FROM funnel_events ARRAY JOIN ['all', client] AS bucket
       GROUP BY unit, bucket
       HAVING countIf(is_event) > 0
          ${def.windowKind === "user" ? "AND (empty({intentIds:Array(String)}) OR unit_intent IN {intentIds:Array(String)})" : ""}
     )
     GROUP BY bucket, level, fmask, unit_intent, has_issue`,
    { ...filterParams(f), ...Object.assign({}, ...conds.map((c) => c.params)) },
  );

  const n = conds.length;
  const reachedIn = (bucket: string) => {
    const counts = Array<number>(n).fill(0);
    for (const r of rows) {
      if (r.bucket !== bucket) continue;
      for (let i = 0; i < Math.min(Number(r.level), n); i++) counts[i] += Number(r.units);
    }
    return counts;
  };
  const reached = reachedIn("all");
  const flagged = Array<number>(n).fill(0);
  for (const r of rows) {
    if (r.bucket !== "all") continue;
    for (let i = 0; i < Math.min(Number(r.level), n); i++) {
      if (Number(r.fmask) & (1 << i)) flagged[i] += Number(r.units);
    }
  }

  const droppedWithIssues = Array<number>(n).fill(0);
  for (const r of rows) {
    const level = Number(r.level);
    if (r.bucket === "all" && Number(r.issue) && level >= 1 && level < n) droppedWithIssues[level] += Number(r.units);
  }

  const byIntent = new Map<string, number[]>();
  for (const r of rows) {
    if (r.bucket !== "all") continue;
    const counts = byIntent.get(r.intent) ?? Array<number>(n).fill(0);
    for (let i = 0; i < Math.min(Number(r.level), n); i++) counts[i] += Number(r.units);
    byIntent.set(r.intent, counts);
  }

  return {
    steps: def.steps.map((s, i) => ({
      label: stepLabel(s),
      count: reached[i],
      fromPrev: i === 0 ? null : ratio(reached[i], reached[i - 1]),
      fromFirst: ratio(reached[i], reached[0]),
      flaggedRate: s.kind === "tool" ? ratio(flagged[i], reached[i]) : null,
    })),
    byClient: CLIENTS.map((client) => ({ client, counts: reachedIn(client) })),
    byIntent: [...byIntent]
      .filter(([, counts]) => counts[0] > 0)
      .map(([intentId, counts]) => ({ intentId, counts }))
      .sort((a, b) => b.counts[0] - a.counts[0] || (a.intentId < b.intentId ? -1 : 1)),
    droppedWithIssues,
  };
}

/** Step choices for the builder: names seen in the project's last 90 days (unknown tools excluded). */
export async function stepOptions(
  projectId: string,
  now: Date = new Date(),
): Promise<{ tools: string[]; widgets: { widgetId: string; action: string }[]; tracks: string[] }> {
  const params = { projectId, sinceMs: now.getTime() - OPTIONS_DAYS * DAY_MS };
  const recent = `project_id = {projectId:String} AND timestamp >= fromUnixTimestamp64Milli({sinceMs:Int64}, 'UTC')`;
  const [tools, widgets, tracks] = await Promise.all([
    run<{ v: string }>(
      `SELECT DISTINCT tool_name AS v FROM events
       WHERE ${recent} AND type = 'tool_call' AND NOT unknown_tool AND tool_name != ''
       ORDER BY v LIMIT ${OPTIONS_LIMIT}`,
      params,
    ),
    run<{ widget_id: string; action: string }>(
      `SELECT DISTINCT widget_id, assumeNotNull(action) AS action FROM events
       WHERE ${recent} AND type = 'widget_action' AND widget_id != '' AND ifNull(action, '') != ''
       ORDER BY widget_id, action LIMIT ${OPTIONS_LIMIT}`,
      params,
    ),
    run<{ v: string }>(
      `SELECT DISTINCT name AS v FROM events
       WHERE ${recent} AND type = 'track' AND name != ''
       ORDER BY v LIMIT ${OPTIONS_LIMIT}`,
      params,
    ),
  ]);
  return {
    tools: tools.map((r) => r.v),
    widgets: widgets.map((r) => ({ widgetId: r.widget_id, action: r.action })),
    tracks: tracks.map((r) => r.v),
  };
}
