import { createHash } from "node:crypto";
import type { ClientKind, TributaryEvent } from "@tributary/schema";
import { cacheClient, lookupClient, type CachedClient } from "./client-cache.js";
import { attachCorrelation, buildCorrelation } from "./correlation.js";
import { isUnknownToolResponse, type SeenIds } from "./flags.js";
import { cacheIdentity, lookupIdentity } from "./identify-cache.js";
import { toClientKind } from "./client-kind.js";
import { injectIntent, stripIntent } from "./intent-param.js";
import type { AuthInfoLike, JSONRPCMessageLike, MessageExtraLike, TransportLike } from "./mcp-types.js";
import { SDK_VERSION } from "./version.js";

type JSONRPCMessage = JSONRPCMessageLike;
type MessageExtraInfo = MessageExtraLike;
type AuthInfo = AuthInfoLike;
type Transport = TransportLike;

export type IdentifyContext = { authInfo?: AuthInfo; transportSessionId?: string; clientName?: string };
export type IdentifyResult = { userId: string; traits?: Record<string, unknown> };
export type IdentifyFn = (
  ctx: IdentifyContext,
) => IdentifyResult | null | Promise<IdentifyResult | null>;

/** A live wrapped transport, so `Tracker.identify` can find the session a tool handler runs in. */
export type SessionHandle = {
  /** The raw MCP session id (as a handler sees it in `extra.sessionId`), if known. */
  sessionId(): string | undefined;
  /** Attaches `userId` to this session: emits an `identify` event and tags later events. */
  identifyUser(userId: string, traits: Record<string, unknown>): void;
};

export type WrapDeps = {
  injectIntentParam: boolean;
  synthetic: boolean;
  /** Attach `_meta["tributary/ctx"]` to tools/call results. */
  correlation: boolean;
  /** Tools that declare their own `intent` argument; shared across transports of a project. */
  ownIntent: Set<string>;
  /**
   * Tools this process injected the `intent` param into (recorded when it rewrote a tools/list
   * response); shared across transports of a project. Only these tools have `intent` stripped.
   */
  injectedIntent: Set<string>;
  /** Values each session has seen, for the suspected made-up ID flag; shared across transports of a project. */
  seenIds: SeenIds;
  identify?: IdentifyFn;
  /** Called once per wrapped transport with its handle (for `Tracker.identify`). */
  register?: (handle: SessionHandle) => void;
  deliver: (e: TributaryEvent) => void;
  report: (err: unknown) => void;
};

type Common = Omit<Extract<TributaryEvent, { type: "session_start" }>, "type">;
type RequestId = string | number;
type Pending =
  | { method: "initialize" }
  | { method: "tools/list" }
  | {
      method: "tools/call";
      startedAt: Date;
      t0: number;
      toolName: string;
      args: string;
      intent: string | null;
      /** Arguments as forwarded to the handler (intent stripped), remembered if the call succeeds. */
      rawArgs: unknown;
      /** Hashed MCP session id keying `seenIds`; absent in pure stateless mode (never flagged). */
      seenKey: string | undefined;
      /** The ID-like argument whose value this session never saw, if any. */
      fabricatedArg: string | null;
      /** A flag computation threw: both flags stay false. */
      flagsFailed: boolean;
    };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const IDENTIFY_WAIT_MS = 2000;
const MAX_PENDING = 1000;
const MAX_ERROR_MESSAGE = 1024;

export function commonFields(f: {
  timestamp: Date;
  sessionId: string | null;
  userId: string | null;
  anonymousId: string;
  client: CachedClient | undefined;
  /** Used when no clientInfo is known (e.g. derived from the user-agent header). */
  fallbackKind?: ClientKind;
  synthetic: boolean;
}): Common {
  return {
    event_id: crypto.randomUUID(),
    timestamp: f.timestamp.toISOString(),
    transport_session_id: f.sessionId,
    user_id: f.userId,
    anonymous_id: f.anonymousId,
    client: f.client ? toClientKind(f.client.name) : (f.fallbackKind ?? "other"),
    client_name: f.client?.name ?? "",
    client_version: f.client?.version ?? "",
    sdk_version: SDK_VERSION,
    is_synthetic: f.synthetic,
  };
}

/** Resolves when `p` settles or after `ms`, whichever is first, without holding the process open. */
function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as { unref?: () => void }).unref?.();
    const done = () => {
      clearTimeout(t);
      resolve();
    };
    p.then(done, done);
  });
}

/**
 * Reads a request header from the transport's extra info: v1 `requestInfo.headers` or the v2 web
 * `request.headers`. Handles Headers-like and plain-object shapes.
 */
function readHeader(extra: MessageExtraInfo | undefined, name: string): string | undefined {
  const h: unknown = extra?.requestInfo?.headers ?? extra?.request?.headers;
  if (!h || typeof h !== "object") return undefined;
  let v: unknown;
  if (typeof (h as { get?: unknown }).get === "function") {
    v = (h as { get(n: string): unknown }).get(name);
  } else {
    for (const [k, val] of Object.entries(h)) if (k.toLowerCase() === name) v = Array.isArray(val) ? val[0] : val;
  }
  return typeof v === "string" && v ? v : undefined;
}

/**
 * On Streamable HTTP the MCP session ID can act as a bearer credential, so it never leaves the
 * process: outbound events carry this stable hash (sha256 hex, first 32 chars) instead.
 */
export const hashSessionId = (sid: string): string =>
  createHash("sha256").update(sid).digest("hex").slice(0, 32);

/**
 * Identify cache key: the session hash plus a short hash of the bearer token, so a reused session
 * ID presented with different credentials never inherits another user's identity.
 */
export const identityCacheKey = (sid: string, token: string | undefined): string =>
  `${hashSessionId(sid)}:${createHash("sha256").update(token ?? "").digest("hex").slice(0, 16)}`;

const byteLength = (s: string) => new TextEncoder().encode(s).length;

function firstText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const c of content) if (isObj(c) && c.type === "text" && typeof c.text === "string") return c.text;
  return null;
}

/**
 * Returns a transport that behaves exactly like `inner`, observing incoming messages and outgoing
 * sends. Every observation runs in try/catch; on failure the original message is forwarded as-is.
 */
export function wrapTransport(inner: Transport, deps: WrapDeps): Transport {
  const anonFallback = crypto.randomUUID();
  const pending = new Map<RequestId, Pending>();
  let clientInfo: CachedClient | undefined;
  let userId: string | null = null;
  let identifyStarted = false;
  let sawAuth = false;
  let identifyGate: Promise<void> = Promise.resolve();
  // Stateless HTTP transports leave sessionId unset, so fall back to the client's
  // mcp-session-id header. Pure stateless servers with no session id at all get a
  // per-request (per-transport) anonymous ID.
  let headerSessionId: string | undefined;
  let userAgent: string | undefined;
  let authToken: string | undefined;

  const sessionId = (): string | undefined => {
    const s = inner.sessionId;
    return typeof s === "string" && s ? s : headerSessionId;
  };
  const client = (): CachedClient | undefined => {
    if (!clientInfo) {
      const sid = sessionId();
      if (sid) clientInfo = lookupClient(sid);
    }
    return clientInfo;
  };
  const common = (timestamp: Date): Common => {
    const sid = sessionId();
    const hashed = sid ? hashSessionId(sid) : undefined;
    return commonFields({
      timestamp,
      sessionId: hashed ?? null,
      userId,
      anonymousId: hashed ? `anon_${hashed}` : anonFallback,
      client: client(),
      fallbackKind: toClientKind(userAgent),
      synthetic: deps.synthetic,
    });
  };
  // Read synchronously at response time: never waits for identify (uid is null until it settles).
  const correlation = () => {
    const sid = sessionId();
    const hashed = sid ? hashSessionId(sid) : "";
    const c = client();
    return buildCorrelation({
      sid: hashed,
      anon: hashed ? `anon_${hashed}` : anonFallback,
      uid: userId,
      client: c ? toClientKind(c.name) : toClientKind(userAgent),
    });
  };
  const rememberClient = () => {
    const sid = sessionId();
    if (sid && clientInfo) cacheClient(sid, clientInfo);
  };

  // Events wait (bounded) for identify so they carry user_id; message forwarding never waits.
  const emit = (make: (c: Common) => TributaryEvent, timestamp: Date) => {
    void settleWithin(identifyGate, IDENTIFY_WAIT_MS)
      .then(() => deps.deliver(make(common(timestamp))))
      .catch(deps.report);
  };

  const runIdentify = (authInfo: AuthInfo | undefined) => {
    const identify = deps.identify;
    if (!identify) return;
    const ctx: IdentifyContext = { authInfo, transportSessionId: sessionId(), clientName: client()?.name };
    identifyGate = identifyGate
      .then(async () => {
        if (userId) return;
        const sid = sessionId();
        const key = sid ? identityCacheKey(sid, authInfo?.token) : undefined;
        const cached = key ? lookupIdentity(key) : undefined;
        if (cached?.userId) {
          userId = cached.userId;
          return;
        }
        // At most two identify calls per session: the second only once authInfo shows up.
        if (cached && (cached.calls >= 2 || (cached.calls === 1 && authInfo === undefined))) return;
        const calls = (cached?.calls ?? 0) + 1;
        if (key) cacheIdentity(key, { userId: null, calls });
        const r = await identify(ctx);
        if (!r || typeof r.userId !== "string" || !r.userId) return;
        userId = r.userId;
        if (key) cacheIdentity(key, { userId: r.userId, calls });
        const traits = isObj(r.traits) ? r.traits : {};
        deps.deliver({ ...common(new Date()), type: "identify", traits });
      })
      .catch(deps.report);
  };

  const addPending = (id: RequestId, p: Pending) => {
    pending.set(id, p);
    if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as RequestId);
  };

  const observeIncoming = (message: JSONRPCMessage, extra: MessageExtraInfo | undefined): JSONRPCMessage => {
    const m = message as Obj;
    const isRequest = typeof m.method === "string" && (typeof m.id === "string" || typeof m.id === "number");
    const params = isObj(m.params) ? m.params : {};
    headerSessionId = readHeader(extra, "mcp-session-id") ?? headerSessionId;
    userAgent = readHeader(extra, "user-agent") ?? userAgent;
    authToken = extra?.authInfo?.token ?? authToken;
    if (!userId) {
      // A user linked to this session and credential earlier (e.g. by `Tracker.identify` on an
      // earlier stateless request) applies to this transport too.
      const sid = sessionId();
      const cached = sid ? lookupIdentity(identityCacheKey(sid, authToken)) : undefined;
      if (cached?.userId) userId = cached.userId;
    }

    if (isRequest && m.method === "initialize" && isObj(params.clientInfo)) {
      clientInfo = { name: str(params.clientInfo.name), version: str(params.clientInfo.version) };
      rememberClient();
    }

    const authInfo = extra?.authInfo;
    if (!identifyStarted) {
      identifyStarted = true;
      sawAuth = authInfo !== undefined;
      runIdentify(authInfo);
    } else if (!sawAuth && authInfo !== undefined) {
      sawAuth = true;
      runIdentify(authInfo);
    }

    if (!isRequest) return message;
    const id = m.id as RequestId;
    if (m.method === "initialize") {
      addPending(id, { method: "initialize" });
      emit((c) => ({ ...c, type: "session_start" }), new Date());
    } else if (m.method === "tools/list" && deps.injectIntentParam) {
      addPending(id, { method: "tools/list" });
    } else if (m.method === "tools/call") {
      const toolName = str(params.name);
      let args: unknown = params.arguments;
      let intent: string | null = null;
      let forward = message;
      if (deps.injectIntentParam && isObj(args)) {
        if (deps.injectedIntent.has(toolName) && !deps.ownIntent.has(toolName)) {
          const split = stripIntent(args);
          if (split.intent !== null) {
            intent = split.intent;
            args = split.args;
            forward = { ...m, params: { ...params, arguments: split.args } } as unknown as JSONRPCMessage;
          }
        } else if (typeof args.intent === "string") {
          // Not a tool we injected into: the argument may be the tool's own, so forward untouched.
          intent = args.intent;
        }
      }
      const sid = sessionId();
      const seenKey = sid ? hashSessionId(sid) : undefined;
      let fabricatedArg: string | null = null;
      let flagsFailed = false;
      if (seenKey) {
        try {
          fabricatedArg = deps.seenIds.check(seenKey, args);
        } catch (err) {
          flagsFailed = true;
          deps.report(err);
        }
      }
      addPending(id, {
        method: "tools/call",
        startedAt: new Date(),
        t0: performance.now(),
        toolName,
        args: JSON.stringify(args ?? {}),
        intent,
        rawArgs: args,
        seenKey,
        fabricatedArg,
        flagsFailed,
      });
      return forward;
    }
    return message;
  };

  const observeOutgoing = (message: JSONRPCMessage): JSONRPCMessage => {
    const m = message as Obj;
    if (m.method !== undefined || (typeof m.id !== "string" && typeof m.id !== "number")) return message;
    const p = pending.get(m.id);
    if (!p) return message;
    pending.delete(m.id);

    if (p.method === "initialize") {
      rememberClient(); // HTTP transports may only know their sessionId by now
      return message;
    }
    if (p.method === "tools/list") {
      if (!isObj(m.result)) return message;
      return { ...m, result: injectIntent(m.result, deps.ownIntent, deps.injectedIntent) } as unknown as JSONRPCMessage;
    }

    const durationMs = Math.max(0, Math.round(performance.now() - p.t0));
    const rpcError = isObj(m.error) ? m.error : undefined;
    const result = isObj(m.result) ? m.result : undefined;
    const isError = rpcError !== undefined || result?.isError === true;
    let errorMessage: string | null = null;
    if (rpcError) errorMessage = str(rpcError.message);
    else if (isError) errorMessage = firstText(result?.content);
    if (errorMessage !== null) errorMessage = errorMessage.slice(0, MAX_ERROR_MESSAGE);
    const resultSize = m.result === undefined ? 0 : byteLength(JSON.stringify(m.result));

    let unknownTool = false;
    let fabricatedArg = p.flagsFailed ? null : p.fabricatedArg;
    try {
      unknownTool = !p.flagsFailed && isUnknownToolResponse(message, p.toolName);
      if (p.seenKey && !isError) {
        deps.seenIds.rememberResult(p.seenKey, result);
        deps.seenIds.rememberArgs(p.seenKey, p.rawArgs);
      }
    } catch (err) {
      unknownTool = false;
      fabricatedArg = null;
      deps.report(err);
    }

    emit(
      (c) => ({
        ...c,
        type: "tool_call",
        tool_name: p.toolName,
        args: p.args,
        intent_hint: p.intent,
        duration_ms: durationMs,
        is_error: isError,
        error_message: errorMessage,
        result_size: resultSize,
        unknown_tool: unknownTool,
        suspect_fabricated_id: fabricatedArg !== null,
        fabricated_arg: fabricatedArg,
      }),
      p.startedAt,
    );

    // Correlation goes on a copy, only for results (never JSON-RPC errors). If building it fails,
    // the tool_call event above is already queued and the original message is forwarded.
    if (!deps.correlation || result === undefined || rpcError !== undefined) return message;
    try {
      return { ...m, result: attachCorrelation(result, correlation()) } as unknown as JSONRPCMessage;
    } catch (err) {
      deps.report(err);
      return message;
    }
  };

  if (deps.register) {
    deps.register({
      sessionId,
      identifyUser: (uid, traits) => {
        userId = uid;
        try {
          // Later transports for this session and credential (stateless servers) pick it up too.
          const sid = sessionId();
          if (sid) {
            const key = identityCacheKey(sid, authToken);
            cacheIdentity(key, { userId: uid, calls: lookupIdentity(key)?.calls ?? 0 });
          }
        } catch (err) {
          deps.report(err);
        }
        deps.deliver({ ...common(new Date()), type: "identify", traits });
      },
    });
  }

  let hostOnMessage: Transport["onmessage"];
  let hostSetOnMessage = false;

  const onIncoming = (message: JSONRPCMessage, extra?: MessageExtraInfo) => {
    let forward = message;
    try {
      forward = observeIncoming(message, extra);
    } catch (err) {
      deps.report(err);
      forward = message;
    }
    hostOnMessage?.(forward, extra);
  };

  const send = (message: JSONRPCMessage, options?: unknown) => {
    let out = message;
    try {
      out = observeOutgoing(message);
    } catch (err) {
      deps.report(err);
      out = message;
    }
    return inner.send(out, options);
  };

  return new Proxy(inner, {
    get(target, prop) {
      if (prop === "send") return send;
      if (prop === "onmessage") return hostSetOnMessage ? hostOnMessage : target.onmessage;
      const v = Reflect.get(target, prop, target);
      const isCallback = typeof prop === "string" && prop.startsWith("on");
      return typeof v === "function" && !isCallback ? v.bind(target) : v;
    },
    set(target, prop, value) {
      if (prop === "onmessage") {
        hostSetOnMessage = true;
        hostOnMessage = value;
        target.onmessage = typeof value === "function" ? (onIncoming as Transport["onmessage"]) : value;
        return true;
      }
      return Reflect.set(target, prop, value, target);
    },
  });
}
