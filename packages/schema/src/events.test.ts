import { describe, expect, it } from "vitest";
import { EventBatchSchema, EventSchema } from "./index.js";

const toolCall = () => ({
  event_id: "6f1c2a52-8f0e-4c1e-9a53-5b0f6f0b2a11",
  type: "tool_call" as const,
  timestamp: "2026-11-25T10:00:00.000Z",
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon-1",
  client: "chatgpt" as const,
  client_name: "ChatGPT",
  client_version: "1.0.0",
  sdk_version: "0.1.0",
  is_synthetic: false,
  tool_name: "search",
  args: '{"q":"hi"}',
  intent_hint: null,
  duration_ms: 12,
  is_error: false,
  error_message: null,
  result_size: 100,
});

describe("EventSchema", () => {
  it("accepts a valid tool_call", () => {
    expect(EventSchema.safeParse(toolCall()).success).toBe(true);
  });
  it("accepts a tool_call without flag fields and defaults them to false/null", () => {
    const r = EventSchema.safeParse(toolCall());
    expect(r.success).toBe(true);
    if (r.success && r.data.type === "tool_call") {
      expect(r.data.unknown_tool).toBe(false);
      expect(r.data.suspect_fabricated_id).toBe(false);
      expect(r.data.fabricated_arg).toBeNull();
    }
  });
  it("accepts unknown_tool, suspect_fabricated_id and fabricated_arg on tool_call", () => {
    const r = EventSchema.safeParse({
      ...toolCall(),
      unknown_tool: true,
      suspect_fabricated_id: true,
      fabricated_arg: "order_id",
    });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === "tool_call") {
      expect(r.data.unknown_tool).toBe(true);
      expect(r.data.suspect_fabricated_id).toBe(true);
      expect(r.data.fabricated_arg).toBe("order_id");
    }
  });
  it("rejects fabricated_arg longer than 128 chars", () => {
    expect(EventSchema.safeParse({ ...toolCall(), fabricated_arg: "a".repeat(128) }).success).toBe(true);
    expect(EventSchema.safeParse({ ...toolCall(), fabricated_arg: "a".repeat(129) }).success).toBe(false);
  });
  it("rejects flag fields on non-tool_call events (strict objects)", () => {
    const session = {
      event_id: "6f1c2a52-8f0e-4c1e-9a53-5b0f6f0b2a12",
      type: "session_start" as const,
      timestamp: "2026-11-25T10:00:00.000Z",
      transport_session_id: null,
      user_id: null,
      anonymous_id: "anon-1",
      client: "chatgpt" as const,
      client_name: "ChatGPT",
      client_version: "1.0.0",
      sdk_version: "0.1.0",
      is_synthetic: false,
    };
    expect(EventSchema.safeParse(session).success).toBe(true);
    for (const extra of [{ unknown_tool: true }, { suspect_fabricated_id: true }, { fabricated_arg: "x" }]) {
      expect(EventSchema.safeParse({ ...session, ...extra }).success).toBe(false);
    }
  });
  it("rejects an unknown client value", () => {
    expect(EventSchema.safeParse({ ...toolCall(), client: "gemini" }).success).toBe(false);
  });
  it("rejects a client-supplied project_id field", () => {
    expect(EventSchema.safeParse({ ...toolCall(), project_id: "p1" }).success).toBe(false);
  });
  it("rejects negative duration_ms", () => {
    expect(EventSchema.safeParse({ ...toolCall(), duration_ms: -1 }).success).toBe(false);
  });
  it("rejects timestamps before 2020 and after 2100", () => {
    for (const timestamp of ["2019-12-31T23:59:59.000Z", "2100-01-01T00:00:01.000Z"]) {
      expect(EventSchema.safeParse({ ...toolCall(), timestamp }).success).toBe(false);
    }
    for (const timestamp of ["2020-01-01T00:00:00.000Z", "2099-12-31T23:59:59.000Z"]) {
      expect(EventSchema.safeParse({ ...toolCall(), timestamp }).success).toBe(true);
    }
  });
  it("rejects duration_ms and result_size above UInt32", () => {
    expect(EventSchema.safeParse({ ...toolCall(), duration_ms: 4_294_967_295 }).success).toBe(true);
    expect(EventSchema.safeParse({ ...toolCall(), duration_ms: 4_294_967_296 }).success).toBe(false);
    expect(EventSchema.safeParse({ ...toolCall(), result_size: 4_294_967_296 }).success).toBe(false);
  });
});

describe("EventBatchSchema", () => {
  it("rejects more than 500 events and zero events", () => {
    expect(EventBatchSchema.safeParse({ schema_version: 1, events: Array(501).fill({}) }).success).toBe(false);
    expect(EventBatchSchema.safeParse({ schema_version: 1, events: [] }).success).toBe(false);
  });
});
