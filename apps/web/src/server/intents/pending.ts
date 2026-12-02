import { run, SESSION_GAP_SECONDS, SESSIONS_CTE } from "../sessions/queries";

export type PendingSession = { sessionId: string; firstEventId: string; endedMs: number; active: boolean };

// Requires {nowMs:Int64}. A session is active while its last event is at most the session gap ago.
const ACTIVE_SQL = `ended_ms >= {nowMs:Int64} - ${SESSION_GAP_SECONDS * 1000}`;

// Needs labelling (spec §5.1): unlabelled (intent_id = '' via join defaults), a provisional label
// on a session that has since ended, or events after the label's last_event_ms.
const PENDING_SQL = `(intent_id = '' OR (provisional = 1 AND NOT (${ACTIVE_SQL})) OR ended_ms > labelled_last_event_ms)`;

/** "oldest" (backlog, worker) works through history in order; "newest" (on view) labels what was just used first. */
export type PendingOrder = "oldest" | "newest";
const ORDER_SQL: Record<PendingOrder, string> = {
  oldest: "started_ms, session_id",
  newest: "ended_ms DESC, session_id",
};

/** Sessions needing a label, oldest first unless `order` is "newest", skipping `excludeFirstEventIds`. */
export async function pendingSessions(
  projectId: string,
  limit: number,
  now = new Date(),
  excludeFirstEventIds: string[] = [],
  order: PendingOrder = "oldest",
): Promise<PendingSession[]> {
  const rows = await run<{ session_id: string; first_event_id: string; ended_ms: string | number; active: number }>(
    `WITH ${SESSIONS_CTE}
     SELECT session_id, first_event_id, ended_ms, ${ACTIVE_SQL} AS active
     FROM sessions
     WHERE ${PENDING_SQL} AND first_event_id NOT IN {exclude:Array(String)}
     ORDER BY ${ORDER_SQL[order]}
     LIMIT {limit:UInt32}`,
    { projectId, nowMs: now.getTime(), limit, exclude: excludeFirstEventIds },
  );
  return rows.map((r) => ({
    sessionId: r.session_id,
    firstEventId: r.first_event_id,
    endedMs: Number(r.ended_ms),
    active: Boolean(r.active),
  }));
}

async function count(projectId: string, where: string, now: Date, params: Record<string, unknown> = {}): Promise<number> {
  const [r] = await run<{ n: string | number }>(
    `WITH ${SESSIONS_CTE} SELECT count() AS n FROM sessions WHERE ${where}`,
    { projectId, nowMs: now.getTime(), ...params },
  );
  return Number(r?.n ?? 0);
}

/** Sessions needing a label; with `startedBeforeMs`, only those that started before it. */
export function countPending(projectId: string, now = new Date(), o: { startedBeforeMs?: number } = {}): Promise<number> {
  if (o.startedBeforeMs === undefined) return count(projectId, PENDING_SQL, now);
  return count(projectId, `${PENDING_SQL} AND started_ms < {before:Int64}`, now, { before: o.startedBeforeMs });
}

export function endedSessionCount(projectId: string, now = new Date()): Promise<number> {
  return count(projectId, `NOT (${ACTIVE_SQL})`, now);
}

/** The most recent ended sessions' ids, for seeding. */
export async function recentEndedSessionIds(projectId: string, limit: number, now = new Date()): Promise<string[]> {
  const rows = await run<{ session_id: string }>(
    `WITH ${SESSIONS_CTE}
     SELECT session_id FROM sessions WHERE NOT (${ACTIVE_SQL})
     ORDER BY started_ms DESC, session_id LIMIT {limit:UInt32}`,
    { projectId, nowMs: now.getTime(), limit },
  );
  return rows.map((r) => r.session_id);
}
