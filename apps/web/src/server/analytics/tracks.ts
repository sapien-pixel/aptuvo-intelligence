/** A track is placed in a session if its time falls within [started, ended + this gap]. */
const PLACE_GAP_MS = 30 * 60_000;
/** An unplaced track is credited to the latest session that ended at most this long before it. */
const ATTRIBUTION_WINDOW_MS = 7 * 86_400_000;

/**
 * Conversion (`track`) placement, appended after SESSIONS_CTE: `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}`.
 * Requires {projectId:String}.
 *
 * - tracks: deduped `track` events (first-received copy wins), one row per event_id.
 * - placed_tracks: tracks plus
 *   - session_id: the same user's session whose [started_ms, ended_ms + 30 min] contains the
 *     event (latest-starting if several, ties broken by session_id), else NULL;
 *   - attributed_session_id: the session credited with the conversion: session_id if placed,
 *     else the user's latest session that started at or before the event and ended at most
 *     7 days before it, else NULL ("Unattributed").
 *   Tracks without a user_id are never placed or attributed.
 */
export const TRACKS_CTE = `
tracks AS (
  SELECT event_id, toUnixTimestamp64Milli(timestamp) AS ts_ms, user_id, name, properties, is_synthetic
  FROM events FINAL
  WHERE project_id = {projectId:String} AND type = 'track'
  ORDER BY event_id, received_at ASC
  LIMIT 1 BY event_id
),
placed_tracks AS (
  SELECT event_id, ts_ms, user_id, name, properties, is_synthetic,
         nullIf(placed, '') AS session_id,
         coalesce(session_id, nullIf(fallback, '')) AS attributed_session_id
  FROM (
    SELECT t.event_id AS event_id, t.ts_ms AS ts_ms, t.user_id AS user_id, t.name AS name,
           t.properties AS properties, t.is_synthetic AS is_synthetic,
           argMaxIf(s.session_id, (s.started_ms, s.session_id),
                    s.session_id != '' AND s.started_ms <= t.ts_ms
                    AND t.ts_ms <= s.ended_ms + ${PLACE_GAP_MS}) AS placed,
           argMaxIf(s.session_id, (s.started_ms, s.session_id),
                    s.session_id != '' AND s.started_ms <= t.ts_ms
                    AND s.ended_ms >= t.ts_ms - ${ATTRIBUTION_WINDOW_MS}) AS fallback
    FROM tracks AS t
    LEFT JOIN (SELECT session_id, user_id, started_ms, ended_ms FROM sessions WHERE user_id IS NOT NULL) AS s
      ON s.user_id = t.user_id
    GROUP BY event_id, ts_ms, user_id, name, properties, is_synthetic
  )
)`;
