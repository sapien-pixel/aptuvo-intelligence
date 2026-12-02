import type { TributaryEvent } from "@tributary/schema";

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:sk_live|sk_test|trib_pk)_[A-Za-z0-9_]+/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
];
const MAX_STRING = 65_536;
const MAX_DEPTH = 20;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function maskString(s: string): string {
  let out = s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}…[truncated]` : s;
  for (const p of SECRET_PATTERNS) out = out.replace(p, "[secret]");
  out = out.replace(EMAIL, "[email]");
  out = out.replace(CARD, (m) => {
    const digits = m.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? "[card]" : m;
  });
  return out;
}

function walk(v: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof v === "string") return maskString(v);
  if (v && typeof v === "object") {
    if (depth >= MAX_DEPTH) return "[depth]";
    if (seen.has(v)) return "[circular]";
    seen.add(v);
    let out: unknown;
    if (Array.isArray(v)) {
      out = v.map((x) => walk(x, depth + 1, seen));
    } else {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) o[k] = walk(val, depth + 1, seen);
      out = o;
    }
    seen.delete(v); // only ancestors count as circular; shared siblings are fine
    return out;
  }
  return v;
}

function redactArgs(args: string): string {
  try {
    return JSON.stringify(walk(JSON.parse(args)));
  } catch {
    return maskString(args);
  }
}

export function defaultRedact(e: TributaryEvent): TributaryEvent {
  try {
    const out = { ...e } as Record<string, unknown>;
    if ("args" in e && typeof e.args === "string") out.args = redactArgs(e.args);
    if ("properties" in e) out.properties = walk(e.properties);
    if ("traits" in e) out.traits = walk(e.traits);
    // Free text from tools and models: error echoes and intent hints often carry PII.
    if ("error_message" in e && typeof e.error_message === "string") out.error_message = maskString(e.error_message);
    if ("intent_hint" in e && typeof e.intent_hint === "string") out.intent_hint = maskString(e.intent_hint);
    return out as TributaryEvent;
  } catch {
    const out = { ...e } as Record<string, unknown>;
    if ("args" in e) out.args = JSON.stringify({ _redaction_failed: true });
    if ("properties" in e) out.properties = {};
    if ("traits" in e) out.traits = {};
    if ("error_message" in e) out.error_message = null;
    if ("intent_hint" in e) out.intent_hint = null;
    return out as TributaryEvent;
  }
}

export function capArgs(json: string, maxBytes = 8192): string {
  const bytes = new TextEncoder().encode(json).length;
  if (bytes <= maxBytes) return json;
  return JSON.stringify({ _truncated: true, _bytes: bytes });
}
