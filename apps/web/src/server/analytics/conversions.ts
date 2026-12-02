import type { ClientKind } from "@tributary/schema";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { type AnalyticsFilters, filterParams, sessionFilterSql } from "./filters";
import { TRACKS_CTE } from "./tracks";

export type ConversionClient = ClientKind | "unattributed";

export type Conversions = {
  identifiedActive: number;
  events: {
    name: string;
    count: number;
    users: number;
    rate: number | null;
    byClient: { client: ConversionClient; count: number }[];
    /** Raw intent ids of the credited session ('' = unlabelled or unattributed); the page folds merges. */
    byIntent: { intentId: string; count: number }[];
  }[];
};

/** Most event names returned, busiest first. */
const MAX_EVENT_NAMES = 50;

export const CONVERSION_CLIENTS: ConversionClient[] = ["chatgpt", "claude", "other", "unattributed"];

type Num = string | number;

/**
 * Conversions (`track` events from identified users) in the range, as rows (name, user_id,
 * credited client, credited intent), after the filters. Each is credited to its attributed session
 * (the session it was placed in, else the user's last session within 7 days), else "unattributed".
 * The client, intent and synthetic filters apply to the credited session (synthetic falls back to
 * the track's own flag when unattributed).
 */
const CREDITED = `
credited AS (
  SELECT t.name AS name, t.user_id AS user_id, t.ts_ms AS ts_ms,
         if(t.attributed_session_id IS NULL, 'unattributed', s.client) AS credited,
         if(t.attributed_session_id IS NULL, '', s.intent_id) AS credited_intent
  FROM (
    SELECT name, user_id, ts_ms, attributed_session_id, ifNull(attributed_session_id, '') AS sid, is_synthetic
    FROM placed_tracks
    WHERE user_id IS NOT NULL AND ts_ms >= {fromMs:Int64} AND ts_ms < {toMs:Int64}
  ) AS t
  LEFT JOIN (SELECT session_id, client, intent_id, is_synthetic FROM sessions) AS s ON s.session_id = t.sid
  WHERE ({includeSynthetic:Bool} OR NOT if(t.attributed_session_id IS NULL, t.is_synthetic, s.is_synthetic))
    AND ({client:String} = 'all' OR credited = {client:String})
    AND (empty({intentIds:Array(String)}) OR credited_intent IN {intentIds:Array(String)})
)`;

/**
 * Per event name: count, unique users, and the split by credited client and intent.
 * `rate` = converting users / identified users with a session passing the filters.
 */
export async function getConversions(f: AnalyticsFilters): Promise<Conversions> {
  const params = filterParams(f);
  const [activeRows, eventRows, intentRows] = await Promise.all([
    run<{ n: Num }>(
      `WITH ${SESSIONS_CTE}
       SELECT uniqExact(user_id) AS n FROM sessions WHERE user_id IS NOT NULL AND ${sessionFilterSql}`,
      params,
    ),
    run<{ name: string; count: Num; users: Num } & Record<ConversionClient, Num>>(
      `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}, ${CREDITED}
       SELECT name, count() AS count, uniqExact(user_id) AS users,
              ${CONVERSION_CLIENTS.map((c) => `countIf(credited = '${c}') AS ${c}`).join(", ")}
       FROM credited
       GROUP BY name
       ORDER BY count DESC, name
       LIMIT ${MAX_EVENT_NAMES}`,
      params,
    ),
    run<{ name: string; intent_id: string; count: Num }>(
      `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}, ${CREDITED}
       SELECT name, credited_intent AS intent_id, count() AS count FROM credited
       GROUP BY name, credited_intent
       ORDER BY name, count DESC, credited_intent`,
      params,
    ),
  ]);

  const byIntent = new Map<string, { intentId: string; count: number }[]>();
  for (const r of intentRows) {
    const list = byIntent.get(r.name) ?? [];
    list.push({ intentId: r.intent_id, count: Number(r.count) });
    byIntent.set(r.name, list);
  }

  const identifiedActive = Number(activeRows[0]?.n ?? 0);
  return {
    identifiedActive,
    events: eventRows.map((r) => {
      const users = Number(r.users);
      return {
        name: r.name,
        count: Number(r.count),
        users,
        rate: identifiedActive > 0 ? users / identifiedActive : null,
        byClient: CONVERSION_CLIENTS.map((client) => ({ client, count: Number(r[client]) })),
        byIntent: byIntent.get(r.name) ?? [],
      };
    }),
  };
}

const DAY_MS = 86_400_000;

/** Credited events with one name per UTC day over `[f.from, f.to)`, zero-filled; same filters and attribution as `getConversions`. */
export async function getKeyConversionDaily(f: AnalyticsFilters, name: string): Promise<{ day: string; count: number }[]> {
  const rows = await run<{ day: string; count: Num }>(
    `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}, ${CREDITED}
     SELECT toString(toDate(fromUnixTimestamp64Milli(ts_ms, 'UTC'))) AS day, count() AS count
     FROM credited WHERE name = {name:String} GROUP BY day`,
    { ...filterParams(f), name },
  );
  const byDay = new Map(rows.map((r) => [r.day, Number(r.count)]));
  const out: { day: string; count: number }[] = [];
  const lastDay = Math.floor((f.to.getTime() - 1) / DAY_MS);
  for (let d = Math.floor(f.from.getTime() / DAY_MS); d <= lastDay; d++) {
    const day = new Date(d * DAY_MS).toISOString().slice(0, 10);
    out.push({ day, count: byDay.get(day) ?? 0 });
  }
  return out;
}
