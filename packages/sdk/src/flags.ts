import { createHash } from "node:crypto";
import type { JSONRPCMessageLike } from "./mcp-types.js";

/**
 * Agent-failure signals computed in-process: an agent calling a tool the server doesn't have, and
 * an agent passing an ID it never saw earlier in the session (likely made up). Everything here is
 * bounded in time and memory; callers still wrap every call in try/catch.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const MAX_DEPTH = 8;
const MAX_LEAVES = 2000;
/** Bounds work on very wide objects/arrays: entries visited (leaves or not) per scan. */
const MAX_VISITS = MAX_LEAVES * 5;
const MAX_TEXT_CHARS = 256 * 1024;
const MAX_VALUE = 128;
const MIN_TOKEN = 3;
const MAX_MESSAGE_SCAN = 1024;

// Splits plain text into candidate IDs. Keeps `-_.:/` inside tokens so "T-4471" or "trip_12" stay
// whole; trailing sentence punctuation is trimmed below.
const TOKEN_SPLIT = /[\s,;"'`()[\]{}<>!?|=*]+/;
const EDGE_PUNCT = /^[.:/]+|[.:/]+$/g;

const UNKNOWN_TOOL = /tool\b.*\bnot found|unknown tool/i;

/** `id`, `ids`, `*_id`, `*_ids` (any case) and camelCase `*Id`, `*ID`, `*Ids`, `*IDs`. */
export function isIdArgName(name: string): boolean {
  return /^ids?$/i.test(name) || /_ids?$/i.test(name) || /[a-z0-9]I[dD]s?$/.test(name);
}

function allText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  let out: string | null = null;
  for (const c of content) {
    if (isObj(c) && c.type === "text" && typeof c.text === "string") {
      out = out === null ? c.text : `${out}\n${c.text}`;
      if (out.length >= MAX_MESSAGE_SCAN) break;
    }
  }
  return out;
}

/**
 * True when the server's own reply to `tools/call` says the tool doesn't exist: a JSON-RPC error
 * (MCP SDK v2: `Tool <name> not found`) or an `isError` result (v1: `MCP error -32602: Tool <name>
 * not found`) whose message names the tool.
 */
export function isUnknownToolResponse(msg: JSONRPCMessageLike, toolName: string): boolean {
  if (!toolName) return false;
  let text: string | null = null;
  if (isObj(msg.error)) text = typeof msg.error.message === "string" ? msg.error.message : null;
  else if (isObj(msg.result) && msg.result.isError === true) text = allText(msg.result.content);
  if (text === null) return false;
  text = text.slice(0, MAX_MESSAGE_SCAN);
  return UNKNOWN_TOOL.test(text) && text.includes(toolName);
}

const digest = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);

type Budget = { leaves: number; visits: number };

/** Collects string leaves (1-128 chars) of `value`, depth ≤ 8, within the shared budget. */
function collectLeaves(value: unknown, depth: number, budget: Budget, out: string[]): void {
  if (budget.leaves >= MAX_LEAVES || budget.visits >= MAX_VISITS) return;
  budget.visits++;
  if (typeof value === "string") {
    if (value.length >= 1 && value.length <= MAX_VALUE) {
      out.push(value);
      budget.leaves++;
    }
    return;
  }
  if (depth >= MAX_DEPTH || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const v of value) {
      if (budget.leaves >= MAX_LEAVES || budget.visits >= MAX_VISITS) return;
      collectLeaves(v, depth + 1, budget, out);
    }
    return;
  }
  for (const k in value) {
    if (budget.leaves >= MAX_LEAVES || budget.visits >= MAX_VISITS) return;
    if (Object.prototype.hasOwnProperty.call(value, k)) collectLeaves((value as Obj)[k], depth + 1, budget, out);
  }
}

function collectText(text: string, budget: Budget, out: string[]): void {
  const t = text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
  const head = t.trimStart()[0];
  if (head === "{" || head === "[") {
    try {
      collectLeaves(JSON.parse(t), 0, budget, out);
      return;
    } catch {
      // not JSON (or cut off by the size limit): fall back to tokens
    }
  }
  for (const raw of t.split(TOKEN_SPLIT)) {
    if (budget.leaves >= MAX_LEAVES) return;
    const tok = raw.replace(EDGE_PUNCT, "");
    if (tok.length >= MIN_TOKEN && tok.length <= MAX_VALUE) {
      out.push(tok);
      budget.leaves++;
    }
  }
}

export type SeenIds = {
  /** Remembers string values from a successful `tools/call` result in this session. */
  rememberResult(key: string, result: unknown): void;
  /** Remembers string argument values of a call that did not error. */
  rememberArgs(key: string, args: unknown): void;
  /** The first ID-like argument (by name) whose value was never seen in this session, else null. */
  check(key: string, args: unknown): string | null;
};

type Session = { values: Set<string>; expires: number };

/**
 * Per-session memory of values the agent could legitimately know: what tool results showed it and
 * what it passed in successful calls. Keyed by the hashed MCP session id; values are stored as
 * truncated SHA-256 digests. Bounded per session (oldest values dropped) and in sessions (least
 * recently used dropped, and any session idle past the TTL).
 */
export function createSeenIds(
  opts: { maxPerSession?: number; maxSessions?: number; ttlMs?: number } = {},
): SeenIds {
  const maxPerSession = opts.maxPerSession ?? 500;
  const maxSessions = opts.maxSessions ?? 1000;
  const ttlMs = opts.ttlMs ?? 30 * 60_000;
  // Insertion order is recency order: every access re-inserts the session at the end.
  const sessions = new Map<string, Session>();

  const evictExpired = (now: number) => {
    for (const [k, s] of sessions) {
      if (s.expires > now) break;
      sessions.delete(k);
    }
  };

  const touch = (key: string, create: boolean): Session | undefined => {
    const now = Date.now();
    evictExpired(now);
    let s = sessions.get(key);
    if (s) sessions.delete(key);
    else if (create) s = { values: new Set(), expires: 0 };
    if (!s) return undefined;
    s.expires = now + ttlMs;
    sessions.set(key, s);
    while (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value as string);
    return s;
  };

  const remember = (key: string, values: string[]) => {
    if (values.length === 0) return;
    const s = touch(key, true)!;
    for (const v of values) {
      const d = digest(v);
      s.values.delete(d); // re-seen values become the newest
      s.values.add(d);
    }
    while (s.values.size > maxPerSession) s.values.delete(s.values.values().next().value as string);
  };

  return {
    rememberResult(key, result) {
      if (!isObj(result)) return;
      const budget: Budget = { leaves: 0, visits: 0 };
      const out: string[] = [];
      if (result.structuredContent !== undefined) collectLeaves(result.structuredContent, 0, budget, out);
      if (Array.isArray(result.content)) {
        for (const c of result.content) {
          if (budget.leaves >= MAX_LEAVES) break;
          if (isObj(c) && c.type === "text" && typeof c.text === "string") collectText(c.text, budget, out);
        }
      }
      remember(key, out);
    },

    rememberArgs(key, args) {
      const out: string[] = [];
      collectLeaves(args, 0, { leaves: 0, visits: 0 }, out);
      remember(key, out);
    },

    check(key, args) {
      if (!isObj(args)) return null;
      const s = touch(key, false);
      for (const name of Object.keys(args).sort()) {
        // fabricated_arg is capped at 128 chars; a cut-off name would be one the agent never used.
        if (name.length > MAX_VALUE || !isIdArgName(name)) continue;
        const v = args[name];
        const candidates = typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
        for (const c of candidates) {
          if (c.length < 1 || c.length > MAX_VALUE) continue;
          if (!s || !s.values.has(digest(c))) return name;
        }
      }
      return null;
    },
  };
}
