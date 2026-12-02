import { SCHEMA_VERSION, type TributaryEvent } from "@tributary/schema";

const MAX_SKEW_MS = 5 * 60 * 1000;

export type RowOptions = {
  /**
   * Sent with a publishable (browser-exposed) key: anyone can forge these, so the event may not
   * claim a user (user_id is forced to null; the session joins a user through the anon -> user
   * identify link instead) or a time outside +/-5 minutes of receipt.
   */
  publishable?: boolean;
};

export type EventsRow = {
  project_id: string;
  schema_version: number;
  received_at: string;
  event_id: string;
  timestamp: string;
  type: string;
  transport_session_id: string | null;
  user_id: string | null;
  anonymous_id: string;
  client: string;
  client_name: string;
  client_version: string;
  sdk_version: string;
  is_synthetic: boolean;
  tool_name: string;
  args: string;
  intent_hint: string | null;
  duration_ms: number;
  is_error: boolean;
  error_message: string | null;
  result_size: number;
  unknown_tool: boolean;
  suspect_fabricated_id: boolean;
  fabricated_arg: string | null;
  name: string;
  widget_id: string;
  action: string | null;
  properties: string;
  traits: string;
};

/** ClickHouse DateTime64(3, 'UTC') text: "YYYY-MM-DD HH:MM:SS.mmm". */
export function chTime(d: Date): string {
  return d.toISOString().replace("T", " ").replace("Z", "");
}

export function toRow(
  event: TributaryEvent,
  projectId: string,
  receivedAt: Date,
  opts: RowOptions = {},
): EventsRow {
  let ts = new Date(event.timestamp);
  if (ts.getTime() > receivedAt.getTime() + MAX_SKEW_MS) ts = receivedAt;
  if (opts.publishable && ts.getTime() < receivedAt.getTime() - MAX_SKEW_MS) ts = receivedAt;

  const row: EventsRow = {
    project_id: projectId,
    schema_version: SCHEMA_VERSION,
    received_at: chTime(receivedAt),
    event_id: event.event_id,
    timestamp: chTime(ts),
    type: event.type,
    transport_session_id: event.transport_session_id,
    user_id: opts.publishable ? null : event.user_id,
    anonymous_id: event.anonymous_id,
    client: event.client,
    client_name: event.client_name,
    client_version: event.client_version,
    sdk_version: event.sdk_version,
    is_synthetic: event.is_synthetic,
    tool_name: "",
    args: "",
    intent_hint: null,
    duration_ms: 0,
    is_error: false,
    error_message: null,
    result_size: 0,
    unknown_tool: false,
    suspect_fabricated_id: false,
    fabricated_arg: null,
    name: "",
    widget_id: "",
    action: null,
    properties: "{}",
    traits: "{}",
  };

  switch (event.type) {
    case "tool_call":
      row.tool_name = event.tool_name;
      row.args = event.args;
      row.intent_hint = event.intent_hint;
      row.duration_ms = event.duration_ms;
      row.is_error = event.is_error;
      row.error_message = event.error_message;
      row.result_size = event.result_size;
      row.unknown_tool = event.unknown_tool ?? false;
      row.suspect_fabricated_id = event.suspect_fabricated_id ?? false;
      row.fabricated_arg = event.fabricated_arg ?? null;
      break;
    case "identify":
      row.traits = JSON.stringify(event.traits);
      break;
    case "track":
      row.name = event.name;
      row.properties = JSON.stringify(event.properties);
      break;
    case "widget_view":
    case "widget_action":
      row.widget_id = event.widget_id;
      row.action = event.action;
      row.properties = JSON.stringify(event.properties);
      break;
    case "session_start":
      break;
  }
  return row;
}
