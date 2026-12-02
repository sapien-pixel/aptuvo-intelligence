import type { TributaryEvent } from "@tributary/schema";
import { clearClientCache, lookupClient } from "./client-cache.js";
import { createSeenIds, type SeenIds } from "./flags.js";
import { clearIdentityCache } from "./identify-cache.js";
import type { ConnectableServer, TransportLike } from "./mcp-types.js";
import { EventQueue } from "./queue.js";
import { capArgs, defaultRedact } from "./redact.js";
import { commonFields, hashSessionId, wrapTransport, type IdentifyFn, type SessionHandle } from "./wrap-transport.js";

export type TrackOptions = {
  projectKey: string;
  endpoint: string; // required until the product domain exists
  identify?: IdentifyFn;
  redact?: (e: TributaryEvent) => TributaryEvent | null; // null drops the event; runs after defaultRedact
  injectIntentParam?: boolean; // default false
  correlation?: boolean; // default true → _meta["tributary/ctx"] on every tools/call result
  synthetic?: boolean; // default false → is_synthetic
  fetch?: typeof fetch;
  onError?: (err: unknown) => void;
  onRejected?: (rejected: { index: number; reason: string }[]) => void;
  flushAt?: number;
  flushIntervalMs?: number;
};

export type Tracker = {
  track(userId: string, name: string, properties?: Record<string, unknown>): void; // conversion events
  /**
   * Links the session a tool handler runs in to `userId` (call it from the handler, passing
   * `{ sessionId: extra.sessionId }`). Emits an `identify` event and later events on that session
   * carry `user_id`. Never throws.
   */
  identify(sessionHint: { sessionId?: string } | undefined, userId: string, traits?: Record<string, unknown>): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
};

type Shared = {
  queue: EventQueue;
  ownIntent: Set<string>;
  injectedIntent: Set<string>;
  seenIds: SeenIds;
  refs: number;
};

// Stateless HTTP servers build a new McpServer per request; one queue per (endpoint, projectKey)
// keeps batching effective and memory bounded. The first track() call's queue options win.
// Each tracker holds a reference; the queue shuts down only when the last tracker does.
const registry = new Map<string, Shared>();
const tracked = new WeakMap<ConnectableServer, Tracker>();

// A McpServer serves one transport at a time; keep a few recent ones for reconnects, bounded.
const MAX_HANDLES = 64;

const noopTracker: Tracker = {
  track() {},
  identify() {},
  flush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

/** Internal: clears shared queues and the client cache. Tests only. */
export function __resetForTests(): void {
  registry.clear();
  clearClientCache();
  clearIdentityCache();
}

/** Wraps the transport of a v1 (`@modelcontextprotocol/sdk`) or v2 (`@modelcontextprotocol/server`) McpServer. */
export function track(server: ConnectableServer, opts: TrackOptions): Tracker {
  const report = (err: unknown) => {
    try {
      opts?.onError?.(err);
    } catch {
      // never throw into the host
    }
  };
  try {
    const existing = tracked.get(server);
    if (existing) return existing;

    const key = `${opts.endpoint}\u0000${opts.projectKey}`;
    let shared = registry.get(key);
    if (!shared) {
      shared = {
        queue: new EventQueue({
          endpoint: opts.endpoint,
          projectKey: opts.projectKey,
          fetch: opts.fetch,
          onError: report,
          onRejected: opts.onRejected,
          flushAt: opts.flushAt,
          flushIntervalMs: opts.flushIntervalMs,
        }),
        ownIntent: new Set(),
        injectedIntent: new Set(),
        seenIds: createSeenIds(),
        refs: 0,
      };
      registry.set(key, shared);
    }
    shared.refs++;
    const { queue } = shared;
    let stopped = false;

    const deliver = (e: TributaryEvent) => {
      try {
        if (stopped) {
          report(new Error("tributary: event dropped because the tracker is shut down"));
          return;
        }
        let ev: TributaryEvent = e.type === "tool_call" ? { ...e, args: capArgs(e.args) } : e;
        ev = defaultRedact(ev);
        if (opts.redact) {
          let out: TributaryEvent | null;
          try {
            out = opts.redact(ev);
          } catch (err) {
            report(err);
            return;
          }
          if (out == null) return;
          ev = out;
        }
        queue.enqueue(ev);
      } catch (err) {
        report(err);
      }
    };

    const handles: SessionHandle[] = [];
    const deps = {
      injectIntentParam: opts.injectIntentParam ?? false,
      synthetic: opts.synthetic ?? false,
      correlation: opts.correlation ?? true,
      ownIntent: shared.ownIntent,
      injectedIntent: shared.injectedIntent,
      seenIds: shared.seenIds,
      identify: opts.identify,
      register: (h: SessionHandle) => {
        handles.push(h);
        if (handles.length > MAX_HANDLES) handles.shift();
      },
      deliver,
      report,
    };

    const connect = server.connect.bind(server);
    server.connect = (transport: TransportLike) => {
      let t = transport;
      try {
        t = wrapTransport(transport, deps);
      } catch (err) {
        report(err);
      }
      return connect(t);
    };

    const tracker: Tracker = {
      track(userId, name, properties) {
        try {
          if (typeof name !== "string" || name.length < 1 || name.length > 128) {
            report(new Error("tributary: track() name must be 1-128 characters"));
            return;
          }
          deliver({
            ...commonFields({
              timestamp: new Date(),
              sessionId: null,
              userId: typeof userId === "string" ? userId : null,
              anonymousId: "server",
              client: undefined,
              synthetic: opts.synthetic ?? false,
            }),
            type: "track",
            name,
            properties: properties && typeof properties === "object" ? properties : {},
          });
        } catch (err) {
          report(err);
        }
      },
      identify(sessionHint, userId, traits) {
        try {
          if (typeof userId !== "string" || userId.length < 1) {
            report(new Error("tributary: identify() userId must be a non-empty string"));
            return;
          }
          const t = traits !== null && typeof traits === "object" && !Array.isArray(traits) ? traits : {};
          const rawSid = sessionHint && typeof sessionHint === "object" ? sessionHint.sessionId : undefined;
          const sid = typeof rawSid === "string" && rawSid ? rawSid : undefined;
          let handle: SessionHandle | undefined;
          if (sid) {
            for (let i = handles.length - 1; i >= 0 && !handle; i--) if (handles[i]!.sessionId() === sid) handle = handles[i];
          } else if (handles.length === 1 && handles[0]!.sessionId() === undefined) {
            handle = handles[0]; // e.g. stdio: one transport, no session id
          }
          if (handle) {
            handle.identifyUser(userId, t);
            return;
          }
          if (!sid) {
            report(new Error("tributary: identify() needs the handler's sessionId to find the session"));
            return;
          }
          // The transport is gone (or belongs to another server); the link is still recorded.
          const hashed = hashSessionId(sid);
          deliver({
            ...commonFields({
              timestamp: new Date(),
              sessionId: hashed,
              userId,
              anonymousId: `anon_${hashed}`,
              client: lookupClient(sid),
              synthetic: opts.synthetic ?? false,
            }),
            type: "identify",
            traits: t,
          });
        } catch (err) {
          report(err);
        }
      },
      flush: () => queue.flush().catch(report),
      shutdown: async () => {
        if (stopped) return;
        stopped = true;
        const s = shared!;
        s.refs--;
        if (s.refs > 0) {
          await queue.flush().catch(report);
          return;
        }
        if (registry.get(key) === s) registry.delete(key);
        await queue.shutdown().catch(report);
      },
    };
    tracked.set(server, tracker);
    return tracker;
  } catch (err) {
    report(err);
    return noopTracker;
  }
}
