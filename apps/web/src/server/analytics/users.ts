import type { ClientKind } from "@tributary/schema";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { type AnalyticsFilters, filterParams, sessionScopeSql } from "./filters";
import { TRACKS_CTE } from "./tracks";

export type UserRow = {
  actor: string;
  userId: string | null;
  traits: Record<string, unknown>;
  firstSeen: string;
  lastSeen: string;
  sessions: number;
  conversions: number;
  primaryClient: ClientKind;
};

type Row = {
  actor: string;
  uid: string | null;
  traits: string;
  first_ms: string | number;
  last_ms: string | number;
  session_count: string | number;
  conversions: string | number;
  primary_client: ClientKind;
};

function parseTraits(json: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Actors with at least one session in range, most recently seen first. First/last seen are
 * all-time (on the filtered client, synthetic only when included); `sessions` counts those in the
 * date range. Traits come from the user's latest `identify`. Conversions are the user's `track`
 * events in range (on the filtered client, judged by the credited session); anonymous actors have none.
 */
export async function listUsers(
  f: AnalyticsFilters & { includeAnonymous: boolean; limit?: number; offset?: number },
): Promise<UserRow[]> {
  const inRange = "started_ms >= {fromMs:Int64} AND started_ms < {toMs:Int64}";
  const rows = await run<Row>(
    `WITH ${SESSIONS_CTE}, ${TRACKS_CTE},
     actors AS (
       SELECT actor, any(user_id) AS uid,
              min(started_ms) AS first_ms, max(ended_ms) AS last_ms,
              countIf(${inRange}) AS session_count,
              topKIf(1)(client, ${inRange})[1] AS primary_client
       FROM sessions
       WHERE ${sessionScopeSql}
       GROUP BY actor
       HAVING session_count > 0 ${f.includeAnonymous ? "" : "AND uid IS NOT NULL"}
     ),
     idents AS (
       SELECT user_id AS ident_user, argMax(traits, timestamp) AS traits
       FROM events
       WHERE project_id = {projectId:String} AND type = 'identify' AND user_id IS NOT NULL
       GROUP BY user_id
     ),
     conv AS (
       SELECT t.user_id AS conv_user, count() AS conversions
       FROM placed_tracks AS t
       LEFT JOIN (SELECT session_id AS sid, client AS sess_client FROM sessions) AS s
         ON s.sid = ifNull(t.attributed_session_id, '')
       WHERE t.user_id IS NOT NULL
         AND t.ts_ms >= {fromMs:Int64} AND t.ts_ms < {toMs:Int64}
         AND ({includeSynthetic:Bool} OR NOT t.is_synthetic)
         AND ({client:String} = 'all' OR s.sess_client = {client:String})
       GROUP BY t.user_id
     )
     SELECT a.actor AS actor, a.uid AS uid, ifNull(i.traits, '{}') AS traits,
            a.first_ms AS first_ms, a.last_ms AS last_ms, a.session_count AS session_count,
            ifNull(c.conversions, 0) AS conversions, a.primary_client AS primary_client
     FROM actors AS a
     LEFT JOIN idents AS i ON i.ident_user = ifNull(a.uid, '')
     LEFT JOIN conv AS c ON c.conv_user = ifNull(a.uid, '')
     ORDER BY last_ms DESC, actor
     LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
    { ...filterParams(f), limit: f.limit ?? 50, offset: f.offset ?? 0 },
  );
  return rows.map((r) => ({
    actor: r.actor,
    userId: r.uid,
    traits: parseTraits(r.traits),
    firstSeen: new Date(Number(r.first_ms)).toISOString(),
    lastSeen: new Date(Number(r.last_ms)).toISOString(),
    sessions: Number(r.session_count),
    conversions: Number(r.conversions),
    primaryClient: r.primary_client,
  }));
}
