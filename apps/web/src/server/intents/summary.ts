import { TRACKS_CTE } from "../analytics/tracks";
import { run, SESSIONS_CTE } from "../sessions/queries";

const VALUE_MAX_CHARS = 40;
const HINT_MAX_CHARS = 120;
// Bounds what a summary query reads; summaries are capped at maxChars anyway.
const ARGS_MAX_CHARS = 8_000;
const EVENTS_PER_SESSION = 300;

/** One line of text, at most `max` chars (ending in … when cut). */
function clip(s: string, max: number): string {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatArgs(args: string): string {
  if (!args) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return clip(args, VALUE_MAX_CHARS);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return clip(JSON.stringify(parsed), VALUE_MAX_CHARS);
  }
  return Object.entries(parsed)
    .map(([k, v]) => `${clip(k, VALUE_MAX_CHARS)}=${clip(typeof v === "string" ? v : JSON.stringify(v), VALUE_MAX_CHARS)}`)
    .join(", ");
}

type EventRow = {
  session_id: string;
  ts_ms: string | number;
  type: string;
  tool_name: string;
  intent_hint: string;
  args: string;
  is_error: boolean | number;
  unknown_tool: boolean | number;
  suspect_fabricated_id: boolean | number;
  widget_id: string;
  action: string;
};

function eventLine(e: EventRow): string {
  if (e.type === "widget_action") return `widget ${clip(e.widget_id, VALUE_MAX_CHARS)}: ${clip(e.action, VALUE_MAX_CHARS)}`;
  const parts = [clip(e.tool_name, VALUE_MAX_CHARS)];
  if (e.intent_hint) parts.push(`"${clip(e.intent_hint, HINT_MAX_CHARS)}"`);
  const args = formatArgs(e.args);
  if (args) parts.push(args);
  const flags = [
    e.is_error ? " [error]" : "",
    e.unknown_tool ? " [unknown tool]" : "",
    e.suspect_fabricated_id ? " [made-up id]" : "",
  ].join("");
  return parts.join(" — ") + flags;
}

/**
 * Compact text summaries (spec §5.3) keyed by session id: `client · duration`, then one line per
 * tool call, widget action and placed track event, in time order, at most `maxChars` each.
 */
export async function buildSummaries(
  projectId: string,
  sessionIds: string[],
  maxChars: number,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (sessionIds.length === 0) return out;
  const params = { projectId, ids: sessionIds };
  const [heads, events, tracks] = await Promise.all([
    run<{ session_id: string; client: string; started_ms: string | number; ended_ms: string | number }>(
      `WITH ${SESSIONS_CTE}
       SELECT session_id, client, started_ms, ended_ms FROM sessions WHERE session_id IN {ids:Array(String)}`,
      params,
    ),
    run<EventRow & { event_id: string }>(
      `WITH ${SESSIONS_CTE}
       SELECT session_id, toString(event_id) AS event_id, toUnixTimestamp64Milli(timestamp) AS ts_ms, type,
              tool_name, ifNull(intent_hint, '') AS intent_hint, substring(args, 1, ${ARGS_MAX_CHARS}) AS args,
              is_error, unknown_tool, suspect_fabricated_id, widget_id, ifNull(action, '') AS action
       FROM sessionized
       WHERE session_id IN {ids:Array(String)} AND type IN ('tool_call', 'widget_action')
       ORDER BY session_id, timestamp, event_id
       LIMIT ${EVENTS_PER_SESSION} BY session_id`,
      params,
    ),
    run<{ session_id: string; event_id: string; ts_ms: string | number; name: string }>(
      `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}
       SELECT session_id, toString(event_id) AS event_id, ts_ms, name FROM placed_tracks
       WHERE session_id IN {ids:Array(String)}
       ORDER BY session_id, ts_ms, event_id
       LIMIT ${EVENTS_PER_SESSION} BY session_id`,
      params,
    ),
  ]);

  const lines = new Map<string, { ts: number; id: string; text: string }[]>();
  const push = (sessionId: string, ts: number, id: string, text: string) => {
    let list = lines.get(sessionId);
    if (!list) lines.set(sessionId, (list = []));
    list.push({ ts, id, text });
  };
  for (const e of events) push(e.session_id, Number(e.ts_ms), e.event_id, eventLine(e));
  for (const t of tracks) push(t.session_id, Number(t.ts_ms), t.event_id, `track: ${clip(t.name, VALUE_MAX_CHARS)}`);

  for (const h of heads) {
    const body = (lines.get(h.session_id) ?? [])
      .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((l) => l.text);
    const text = [`${h.client} · ${formatDuration(Number(h.ended_ms) - Number(h.started_ms))}`, ...body].join("\n");
    out.set(h.session_id, text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text);
  }
  return out;
}
