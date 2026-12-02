import { describe, expect, it } from "vitest";
import type { TributaryEvent } from "@tributary/schema";
import { capArgs, defaultRedact } from "./redact.js";

const base = {
  event_id: "00000000-0000-4000-8000-000000000000",
  timestamp: "2026-01-01T00:00:00.000Z",
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon",
  client: "other" as const,
  client_name: "x",
  client_version: "1",
  sdk_version: "0.1.0",
  is_synthetic: false,
};
const toolCall = (over: { args: string; error_message?: string | null; intent_hint?: string | null }): TributaryEvent => ({
  ...base,
  type: "tool_call",
  tool_name: "t",
  intent_hint: null,
  duration_ms: 1,
  is_error: false,
  error_message: null,
  result_size: 0,
  ...over,
});
const track = (properties: Record<string, unknown>): TributaryEvent => ({
  ...base,
  type: "track",
  name: "n",
  properties,
});

describe("defaultRedact", () => {
  it("masks emails, keys and card numbers in nested args", () => {
    const e = toolCall({
      args: JSON.stringify({
        to: "maria@acme.com",
        k: "sk_live_abc123",
        n: "4242 4242 4242 4242",
        ok: "Lisbon",
      }),
    });
    expect(JSON.parse((defaultRedact(e) as { args: string }).args)).toEqual({
      to: "[email]",
      k: "[secret]",
      n: "[card]",
      ok: "Lisbon",
    });
  });

  it("walks nested objects and arrays", () => {
    const e = toolCall({ args: JSON.stringify({ a: [{ b: "x@y.io" }, "Bearer abc.def"], n: 5 }) });
    expect(JSON.parse((defaultRedact(e) as { args: string }).args)).toEqual({
      a: [{ b: "[email]" }, "[secret]"],
      n: 5,
    });
  });

  it("masks other secret shapes", () => {
    const e = track({
      a: "sk_test_zzz",
      b: "trib_pk_abc123",
      c: "sk-proj-abcdefgh12345",
      d: "Authorization: Bearer tok_123",
    });
    expect((defaultRedact(e) as { properties: unknown }).properties).toEqual({
      a: "[secret]",
      b: "[secret]",
      c: "[secret]",
      d: "Authorization: [secret]",
    });
  });

  it("masks the raw text when args is not JSON", () => {
    const e = toolCall({ args: "mail bob@x.com now" });
    expect((defaultRedact(e) as { args: string }).args).toBe("mail [email] now");
  });

  it("redacts properties and traits, leaving non-strings alone", () => {
    const t = track({ email: "a@b.co", n: 3, nested: { c: "4111-1111-1111-1111" }, ok: true });
    expect((defaultRedact(t) as { properties: unknown }).properties).toEqual({
      email: "[email]",
      n: 3,
      nested: { c: "[card]" },
      ok: true,
    });
    const id: TributaryEvent = { ...base, type: "identify", traits: { e: "a@b.co" } };
    expect((defaultRedact(id) as { traits: unknown }).traits).toEqual({ e: "[email]" });
  });

  it("does not mask epoch-ms timestamps or non-Luhn numbers", () => {
    const e = track({ ts: "1732540800000", id: "1234567890123456", t: "at 1732540800000 ms" });
    expect((defaultRedact(e) as { properties: unknown }).properties).toEqual({
      ts: "1732540800000",
      id: "1234567890123456",
      t: "at 1732540800000 ms",
    });
  });

  it("does not mutate its input", () => {
    const props = { e: "a@b.co", nested: { c: "sk_live_x" } };
    const e = track(props);
    const snapshot = JSON.stringify(e);
    const out = defaultRedact(e);
    expect(JSON.stringify(e)).toBe(snapshot);
    expect(out).not.toBe(e);
  });

  it("passes through events without args/properties/traits", () => {
    const e: TributaryEvent = { ...base, type: "session_start" };
    expect(defaultRedact(e)).toEqual(e);
  });
});

describe("defaultRedact robustness", () => {
  it("handles circular properties", () => {
    const p: Record<string, unknown> = { a: "x@y.io" };
    p.self = p;
    const out = defaultRedact(track(p)) as { properties: Record<string, unknown> };
    expect(out.properties.a).toBe("[email]");
    expect(out.properties.self).toBe("[circular]");
    expect(p.self).toBe(p);
  });
  it("stops at depth 20", () => {
    let o: Record<string, unknown> = { leaf: "a@b.co" };
    for (let i = 0; i < 50; i++) o = { n: o };
    const out = defaultRedact(track(o));
    expect(JSON.stringify(out)).toContain("[depth]");
    expect(JSON.stringify(o)).toContain("a@b.co");
  });
  it("never throws on hostile values", () => {
    const p = { get boom(): string { throw new Error("x"); } };
    const out = defaultRedact(track(p)) as { properties: unknown };
    expect(out.properties).toEqual({});
  });
  it("truncates huge strings in linear time", () => {
    const e = track({ s: "a".repeat(2_000_000) });
    const t = performance.now();
    const out = defaultRedact(e) as unknown as { properties: { s: string } };
    expect(performance.now() - t).toBeLessThan(200);
    expect(out.properties.s).toBe("a".repeat(65_536) + "…[truncated]");
  });
});

describe("capArgs", () => {
  it("caps a 2 MB args payload at 8 KB", () => {
    expect(JSON.parse(capArgs(JSON.stringify({ doc: "x".repeat(2_000_000) })))).toEqual({
      _truncated: true,
      _bytes: 2_000_010,
    });
  });
  it("leaves small payloads alone", () => {
    expect(capArgs('{"a":1}')).toBe('{"a":1}');
  });
  it("counts bytes, not characters", () => {
    const s = JSON.stringify({ a: "é".repeat(5000) });
    expect(JSON.parse(capArgs(s))._truncated).toBe(true);
  });
});

describe("defaultRedact free-text tool_call fields", () => {
  it("masks emails, secrets and cards in error_message without mutating input", () => {
    const e = toolCall({ args: "{}", error_message: "user jane@x.com token sk_live_abc123 card 4242 4242 4242 4242" });
    const out = defaultRedact(e) as Extract<TributaryEvent, { type: "tool_call" }>;
    expect(out.error_message).toBe("user [email] token [secret] card [card]");
    expect((e as { error_message: string }).error_message).toContain("jane@x.com");
  });

  it("masks intent_hint and truncates very long values", () => {
    const out = defaultRedact(toolCall({ args: "{}", intent_hint: "email bob@y.org with sk_live_abc123" })) as Extract<
      TributaryEvent,
      { type: "tool_call" }
    >;
    expect(out.intent_hint).toBe("email [email] with [secret]");
    const long = defaultRedact(toolCall({ args: "{}", intent_hint: "a".repeat(70_000) })) as { intent_hint: string };
    expect(long.intent_hint.endsWith("…[truncated]")).toBe(true);
    expect(long.intent_hint.length).toBe(65_536 + "…[truncated]".length);
  });

  it("leaves null error_message and intent_hint as null", () => {
    const out = defaultRedact(toolCall({ args: "{}" })) as { error_message: unknown; intent_hint: unknown };
    expect(out.error_message).toBeNull();
    expect(out.intent_hint).toBeNull();
  });
});
