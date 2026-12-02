import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

export const ClientKindSchema = z.enum(["chatgpt", "claude", "other"]);
export type ClientKind = z.infer<typeof ClientKindSchema>;

const UINT32_MAX = 4_294_967_295;
const MIN_TS = Date.parse("2020-01-01T00:00:00Z");
const MAX_TS = Date.parse("2100-01-01T00:00:00Z");
const uint32 = z.number().int().min(0).max(UINT32_MAX);

const common = {
  event_id: z.uuid(),
  timestamp: z.iso
    .datetime({ offset: true })
    .refine((t) => {
      const ms = Date.parse(t);
      return ms >= MIN_TS && ms <= MAX_TS;
    }, "timestamp out of range"),
  transport_session_id: z.string().nullable(),
  user_id: z.string().nullable(),
  anonymous_id: z.string().min(1).max(128),
  client: ClientKindSchema,
  client_name: z.string(),
  client_version: z.string(),
  sdk_version: z.string(),
  is_synthetic: z.boolean(),
};

const bag = z.record(z.string(), z.unknown());

const SessionStart = z.strictObject({ ...common, type: z.literal("session_start") });

const ToolCall = z.strictObject({
  ...common,
  type: z.literal("tool_call"),
  tool_name: z.string(),
  args: z.string(),
  intent_hint: z.string().nullable(),
  duration_ms: uint32,
  is_error: z.boolean(),
  error_message: z.string().nullable(),
  result_size: uint32,
  // Agent-failure flags, optional on input (older SDKs omit them). fabricated_arg is an argument
  // name, never a value.
  unknown_tool: z.boolean().default(false),
  suspect_fabricated_id: z.boolean().default(false),
  fabricated_arg: z.string().max(128).nullable().default(null),
});

const Identify = z.strictObject({ ...common, type: z.literal("identify"), traits: bag });

const Track = z.strictObject({
  ...common,
  type: z.literal("track"),
  name: z.string().min(1).max(128),
  properties: bag,
});

const widget = {
  ...common,
  widget_id: z.string(),
  action: z.string().nullable(),
  properties: bag,
};
const WidgetView = z.strictObject({ ...widget, type: z.literal("widget_view") });
const WidgetAction = z.strictObject({ ...widget, type: z.literal("widget_action") });

export const EventSchema = z.discriminatedUnion("type", [
  SessionStart,
  ToolCall,
  Identify,
  Track,
  WidgetView,
  WidgetAction,
]);
// Input type: defaulted fields (tool_call flags) stay optional for producers such as the SDK.
export type TributaryEvent = z.input<typeof EventSchema>;

// Events are validated one by one by the ingest task, so one bad event doesn't reject the batch.
export const EventBatchSchema = z.object({
  schema_version: z.literal(SCHEMA_VERSION),
  events: z.array(z.unknown()).min(1).max(500),
});
