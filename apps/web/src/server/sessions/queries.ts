import type { ClientKind } from "@tributary/schema";
import { filterParams, sessionFilterSql } from "../analytics/filters";
import { getClickHouse } from "../clickhouse";

export type SessionSummary = {
  sessionId: string;
  actor: string;
  userId: string | null;
  client: ClientKind;
  clientName: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  toolCalls: number;
  errors: number;
  uiActions: number;
  unknownToolCalls: number;
  fabricatedCalls: number;
  isSynthetic: boolean;
  /** Null when the session has not been labelled. */
  intentId: string | null;
  goal: string | null;
  provisional: boolean;
};

export type TimelineEvent = {
  eventId: string;
  type: string;
  timestamp: string;
  toolName: string | null;
  intentHint: string | null;
  args: string | null;
  durationMs: number | null;
  isError: boolean;
  errorMessage: string | null;
  name: string | null;
  widgetId: string | null;
  action: string | null;
  properties: string | null;
  unknownTool: boolean;
  suspectFabricatedId: boolean;
  fabricatedArg: string | null;
};

export type SessionTimeline = SessionSummary & { events: TimelineEvent[] };

/** A session ends after this many seconds without events. */
export const SESSION_GAP_SECONDS = 1800;
const SESSION_ID_RE = /^[0-9a-f]{1,16}$/;

/**
 * A session id from a URL as SESSIONS_CTE writes it (16 hex chars), or null if malformed. Ids
 * minted before the left-pad fix dropped leading zero bytes, so short ids are padded.
 */
function normalizeSessionId(id: string): string | null {
  return SESSION_ID_RE.test(id) ? id.padStart(16, "0") : null;
}

/**
 * The single sessionization definition, shared by every read path. Requires the
 * {projectId:String} parameter. Defines CTEs `sessionized` (one row per event with
 * actor/session_id) and `sessions` (one row per session, with started_ms/ended_ms and
 * agent-failure flag counts: unknown_tool_calls, fabricated_calls, flagged). `sessions_raw`
 * is the aggregation; `sessions` left-joins session_intents labels onto it by first_event_id
 * (the session's earliest event, stable when an identify changes session_id). Unlabelled
 * sessions get intent_id = '', goal = '', provisional = 0 and labelled_last_event_ms = 0 (ifNull,
 * so this holds whatever join_use_nulls is).
 *
 * - base: deduped by event_id (ingest clamps future timestamps, so a retried event
 *   can exist twice under different sort keys; the first-received copy wins), track events excluded.
 * - recovered: a non-session_start event with client_name = '' (e.g. a tool_call served by
 *   another server instance) takes client/client_name from the project's latest session_start
 *   with the same non-empty transport_session_id at or before it (else the latest overall), so
 *   sessionization does not split by client.
 * - actor: user_id, else the user an `identify` linked to this anonymous_id (latest
 *   wins), else anonymous_id.
 * - a new session starts per (actor, client) after a gap above 30 minutes; the id
 *   hashes the session's first timestamp, so it is stable as later events arrive. It is
 *   always 16 hex chars: hex() drops a UInt64's leading zero bytes, so it is left-padded.
 */
export const SESSIONS_CTE = `
base AS (
  SELECT event_id, type, timestamp, transport_session_id, user_id, anonymous_id, client, client_name, is_synthetic,
         tool_name, args, intent_hint, duration_ms, is_error, error_message, name,
         widget_id, action, properties, unknown_tool, suspect_fabricated_id, fabricated_arg
  FROM events FINAL
  WHERE project_id = {projectId:String} AND type != 'track'
  ORDER BY event_id, received_at ASC
  LIMIT 1 BY event_id
),
starts AS (
  SELECT transport_session_id AS tsid, arraySort(groupArray((timestamp, client, client_name))) AS arr
  FROM base
  WHERE type = 'session_start' AND ifNull(transport_session_id, '') != ''
  GROUP BY tsid
),
joined AS (
  SELECT b.*, s.arr AS start_arr
  FROM base AS b LEFT JOIN starts AS s ON s.tsid = ifNull(b.transport_session_id, '')
),
recovered AS (
  SELECT * EXCEPT (start_arr, client, client_name),
         if(needs, pick.2, client) AS client,
         if(needs, pick.3, client_name) AS client_name
  FROM (
    SELECT *,
           type != 'session_start' AND client_name = '' AND length(start_arr) > 0 AS needs,
           start_arr[if(arrayLastIndex(x -> x.1 <= timestamp, start_arr) > 0,
                        arrayLastIndex(x -> x.1 <= timestamp, start_arr),
                        length(start_arr))] AS pick
    FROM joined
  )
),
links AS (
  SELECT anonymous_id, argMax(user_id, timestamp) AS linked_user
  FROM recovered
  WHERE type = 'identify' AND user_id IS NOT NULL
  GROUP BY anonymous_id
),
resolved AS (
  SELECT b.*, coalesce(b.user_id, nullIf(l.linked_user, '')) AS resolved_user,
         coalesce(resolved_user, b.anonymous_id) AS actor
  FROM recovered AS b LEFT JOIN links AS l ON l.anonymous_id = b.anonymous_id
),
gapped AS (
  SELECT *, lagInFrame(timestamp, 1, toDateTime64(0, 3, 'UTC')) OVER (
    PARTITION BY actor, client ORDER BY timestamp, event_id
    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS prev_ts
  FROM resolved
),
numbered AS (
  SELECT *, sum(timestamp > prev_ts + INTERVAL ${SESSION_GAP_SECONDS} SECOND) OVER (
    PARTITION BY actor, client ORDER BY timestamp, event_id
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS seq
  FROM gapped
),
sessionized AS (
  SELECT *, leftPad(lower(hex(cityHash64({projectId:String}, actor, client,
         min(timestamp) OVER (PARTITION BY actor, client, seq)))), 16, '0') AS session_id
  FROM numbered
),
sessions_raw AS (
  SELECT session_id,
         toString(argMin(event_id, (timestamp, event_id))) AS first_event_id,
         any(actor) AS actor,
         any(resolved_user) AS user_id,
         any(client) AS client,
         any(client_name) AS client_name,
         toUnixTimestamp64Milli(min(timestamp)) AS started_ms,
         toUnixTimestamp64Milli(max(timestamp)) AS ended_ms,
         countIf(type = 'tool_call') AS tool_calls,
         countIf(type = 'tool_call' AND is_error) AS errors,
         countIf(type = 'widget_action') AS ui_actions,
         countIf(type = 'tool_call' AND unknown_tool) AS unknown_tool_calls,
         countIf(type = 'tool_call' AND suspect_fabricated_id) AS fabricated_calls,
         countIf(type = 'tool_call' AND (unknown_tool OR suspect_fabricated_id)) > 0 AS flagged,
         max(is_synthetic) AS is_synthetic
  FROM sessionized
  GROUP BY session_id
),
sessions AS (
  SELECT r.*, ifNull(l.intent_id, '') AS intent_id, ifNull(l.goal, '') AS goal,
         ifNull(l.provisional, 0) AS provisional, ifNull(l.last_event_ms, 0) AS labelled_last_event_ms
  FROM sessions_raw AS r
  LEFT JOIN (
    SELECT first_event_id, intent_id, goal, provisional, last_event_ms
    FROM session_intents FINAL
    WHERE project_id = {projectId:String}
  ) AS l ON l.first_event_id = r.first_event_id
)`;

type SessionRow = {
  session_id: string;
  actor: string;
  user_id: string | null;
  client: ClientKind;
  client_name: string;
  started_ms: string | number;
  ended_ms: string | number;
  tool_calls: string | number;
  errors: string | number;
  ui_actions: string | number;
  unknown_tool_calls: string | number;
  fabricated_calls: string | number;
  is_synthetic: boolean | number;
  intent_id: string;
  goal: string;
  provisional: number;
};

const SESSION_COLUMNS =
  "session_id, actor, user_id, client, client_name, started_ms, ended_ms, tool_calls, errors, ui_actions, unknown_tool_calls, fabricated_calls, is_synthetic, intent_id, goal, provisional";

const iso = (ms: string | number) => new Date(Number(ms)).toISOString();

function toSummary(r: SessionRow): SessionSummary {
  return {
    sessionId: r.session_id,
    actor: r.actor,
    userId: r.user_id,
    client: r.client,
    clientName: r.client_name,
    startedAt: iso(r.started_ms),
    endedAt: iso(r.ended_ms),
    durationMs: Number(r.ended_ms) - Number(r.started_ms),
    toolCalls: Number(r.tool_calls),
    errors: Number(r.errors),
    uiActions: Number(r.ui_actions),
    unknownToolCalls: Number(r.unknown_tool_calls),
    fabricatedCalls: Number(r.fabricated_calls),
    isSynthetic: Boolean(r.is_synthetic),
    intentId: r.intent_id || null,
    goal: r.goal || null,
    provisional: Boolean(r.provisional),
  };
}

export async function run<T>(query: string, params: Record<string, unknown>): Promise<T[]> {
  const rs = await getClickHouse().query({ query, query_params: params, format: "JSONEachRow" });
  return rs.json<T>();
}

export type SessionFlag = "any" | "unknown_tool" | "fabricated";

const FLAG_SQL: Record<SessionFlag, string> = {
  any: "flagged",
  unknown_tool: "unknown_tool_calls > 0",
  fabricated: "fabricated_calls > 0",
};

export async function listSessions(p: {
  projectId: string;
  from: Date;
  to: Date;
  client?: ClientKind | "all";
  includeSynthetic: boolean;
  /** Only sessions labelled with one of these intents (merged sources already expanded). */
  intentIds?: string[];
  /** Only sessions with a flagged tool call (any kind, or just one kind). */
  flag?: SessionFlag;
  /** Only this actor's sessions. */
  actor?: string;
  /** Only sessions with at least one tool_call of this tool. */
  tool?: string;
  limit?: number;
  offset?: number;
}): Promise<SessionSummary[]> {
  const rows = await run<SessionRow>(
    `WITH ${SESSIONS_CTE}
     SELECT ${SESSION_COLUMNS} FROM sessions
     WHERE ${sessionFilterSql}
       ${p.flag ? `AND ${FLAG_SQL[p.flag]}` : ""}
       ${p.actor !== undefined ? "AND actor = {actor:String}" : ""}
       ${p.tool !== undefined ? "AND session_id IN (SELECT session_id FROM sessionized WHERE type = 'tool_call' AND tool_name = {tool:String})" : ""}
     ORDER BY started_ms DESC, session_id
     LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
    {
      ...filterParams({ ...p, client: p.client ?? "all" }),
      ...(p.actor !== undefined && { actor: p.actor }),
      ...(p.tool !== undefined && { tool: p.tool }),
      limit: p.limit ?? 50,
      offset: p.offset ?? 0,
    },
  );
  return rows.map(toSummary);
}

export async function getSessionTimeline(p: {
  projectId: string;
  sessionId: string;
}): Promise<SessionTimeline | null> {
  const sessionId = normalizeSessionId(p.sessionId);
  if (!sessionId) return null;
  const params = { projectId: p.projectId, sessionId };
  const [summary] = await run<SessionRow>(
    `WITH ${SESSIONS_CTE}
     SELECT ${SESSION_COLUMNS} FROM sessions WHERE session_id = {sessionId:String}`,
    params,
  );
  if (!summary) return null;
  const events = await run<{
    event_id: string;
    type: string;
    ts_ms: string | number;
    tool_name: string;
    intent_hint: string | null;
    args: string;
    duration_ms: number;
    is_error: boolean | number;
    error_message: string | null;
    name: string;
    widget_id: string;
    action: string | null;
    properties: string;
    unknown_tool: boolean | number;
    suspect_fabricated_id: boolean | number;
    fabricated_arg: string | null;
  }>(
    `WITH ${SESSIONS_CTE}
     SELECT event_id, type, toUnixTimestamp64Milli(timestamp) AS ts_ms, tool_name, intent_hint,
            args, duration_ms, is_error, error_message, name, widget_id, action, properties,
            unknown_tool, suspect_fabricated_id, fabricated_arg
     FROM sessionized WHERE session_id = {sessionId:String}
     ORDER BY timestamp, event_id`,
    params,
  );
  return {
    ...toSummary(summary),
    events: events.map((e) => ({
      eventId: e.event_id,
      type: e.type,
      timestamp: iso(e.ts_ms),
      toolName: e.tool_name || null,
      intentHint: e.intent_hint,
      args: e.args || null,
      durationMs: e.type === "tool_call" ? Number(e.duration_ms) : null,
      isError: Boolean(e.is_error),
      errorMessage: e.error_message,
      name: e.name || null,
      widgetId: e.widget_id || null,
      action: e.action,
      properties: e.properties || null,
      unknownTool: e.type === "tool_call" && Boolean(e.unknown_tool),
      suspectFabricatedId: e.type === "tool_call" && Boolean(e.suspect_fabricated_id),
      fabricatedArg: e.fabricated_arg || null,
    })),
  };
}

export async function adjacentSessions(p: {
  projectId: string;
  sessionId: string;
}): Promise<{ previousId: string | null; nextId: string | null }> {
  const sessionId = normalizeSessionId(p.sessionId);
  if (!sessionId) return { previousId: null, nextId: null };
  const [r] = await run<{ previous_id: string; next_id: string }>(
    `WITH ${SESSIONS_CTE},
     target AS (SELECT actor, started_ms, session_id FROM sessions WHERE session_id = {sessionId:String})
     SELECT
       argMaxIf(s.session_id, (s.started_ms, s.session_id),
                (s.started_ms, s.session_id) < (t.started_ms, t.session_id)) AS previous_id,
       argMinIf(s.session_id, (s.started_ms, s.session_id),
                (s.started_ms, s.session_id) > (t.started_ms, t.session_id)) AS next_id
     FROM sessions AS s INNER JOIN target AS t ON s.actor = t.actor`,
    { projectId: p.projectId, sessionId },
  );
  return { previousId: r?.previous_id || null, nextId: r?.next_id || null };
}
