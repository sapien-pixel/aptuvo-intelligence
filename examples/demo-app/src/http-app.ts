import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { isInitializeRequest, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import type { TrackOptions } from "@tributary/sdk";
import { createDemoServer, type DemoServer } from "./server.js";

export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_SESSIONS = 200;
export const IDLE_MS = 30 * 60_000;
const DRAIN_GRACE_MS = 1_000;

export type HttpAppOptions = {
  tracker: TrackOptions;
  maxBodyBytes?: number;
  maxSessions?: number;
  idleMs?: number;
  /** Builds the MCP server + tracker for a new session (tests inject a spy). */
  createDemo?: (tracker: TrackOptions) => DemoServer;
  log?: (msg: string) => void;
};

type Session = { transport: WebStandardStreamableHTTPServerTransport; demo: DemoServer; lastSeen: number };

export type HttpApp = {
  server: Server;
  sessions: Map<string, Session>;
  /** Closes sessions idle for longer than `idleMs` (run periodically). */
  sweep: (now?: number) => void;
  closeAll: () => Promise<void>;
};

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
}

/** Reads the body, or resolves `null` (and stops reading) as soon as it exceeds `limit` bytes. */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };
    const onData = (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        cleanup();
        req.pause();
        resolve(null);
        return;
      }
      chunks.push(c);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (e: Error) => {
      cleanup();
      reject(e);
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

function toWebRequest(req: IncomingMessage, body: Buffer | undefined, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
  }
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  return new Request(url, { method: req.method, headers, body: body?.length ? new Uint8Array(body) : undefined, signal });
}

async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => (headers[k] = v));
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  // Stream (SSE responses stay open until the transport finishes them or the client goes away).
  const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  res.on("close", () => body.destroy());
  body.on("error", () => res.end());
  body.pipe(res);
}

export function createHttpApp(opts: HttpAppOptions): HttpApp {
  const maxBody = opts.maxBodyBytes ?? MAX_BODY_BYTES;
  const maxSessions = opts.maxSessions ?? MAX_SESSIONS;
  const idleMs = opts.idleMs ?? IDLE_MS;
  const createDemo = opts.createDemo ?? ((tracker: TrackOptions) => createDemoServer({ tracker }));
  const log = opts.log ?? ((m: string) => console.log(m));
  const sessions = new Map<string, Session>();
  let pendingInits = 0;

  async function disposeDemo(transport: WebStandardStreamableHTTPServerTransport, demo: DemoServer): Promise<void> {
    await transport.close().catch(() => {});
    await demo.server.close().catch(() => {});
    await demo.tracker?.shutdown().catch(() => {});
  }

  async function closeSession(id: string, reason: string): Promise<void> {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    log(`session ${id.slice(0, 8)} closed (${reason})`);
    await disposeDemo(s.transport, s.demo);
  }

  async function newSession(): Promise<{ transport: WebStandardStreamableHTTPServerTransport; demo: DemoServer }> {
    const demo = createDemo(opts.tracker);
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, demo, lastSeen: Date.now() });
      },
      onsessionclosed: (id) => void closeSession(id, "client"),
    });
    transport.onclose = () => {
      if (transport.sessionId) void closeSession(transport.sessionId, "transport");
    };
    await demo.server.connect(transport); // track() already wrapped connect()
    return { transport, demo };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    let fresh: { transport: WebStandardStreamableHTTPServerTransport; demo: DemoServer } | undefined;
    try {
      let body: Buffer | undefined;
      if (req.method === "POST") {
        const read = await readBody(req, maxBody);
        if (read === null) {
          // Stop buffering. Closing a socket with unread input makes the kernel send RST, which can
          // discard the 413 before the client reads it (so no `Connection: close` either): discard the
          // rest without keeping it for a short grace period, then drop the connection regardless.
          jsonRpcError(res, 413, -32600, `Request body exceeds ${maxBody} bytes`);
          req.resume();
          const kill = setTimeout(() => req.destroy(), DRAIN_GRACE_MS);
          kill.unref();
          req.once("close", () => clearTimeout(kill));
          return;
        }
        body = read;
      }
      let parsed: unknown;
      if (body?.length) {
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          jsonRpcError(res, 400, -32700, "Parse error");
          return;
        }
      }

      const sid = req.headers["mcp-session-id"];
      let transport: WebStandardStreamableHTTPServerTransport;
      if (typeof sid === "string") {
        const s = sessions.get(sid);
        if (!s) {
          jsonRpcError(res, 404, -32001, "Session not found");
          return;
        }
        s.lastSeen = Date.now();
        // A GET SSE stream can stay open far longer than the idle window; count its end as activity too.
        res.on("close", () => {
          const live = sessions.get(sid);
          if (live) live.lastSeen = Date.now();
        });
        transport = s.transport;
      } else if (req.method === "POST" && isInitializeRequest(parsed)) {
        if (sessions.size + pendingInits >= maxSessions) {
          jsonRpcError(res, 503, -32000, "Server busy: too many sessions");
          return;
        }
        pendingInits++;
        try {
          fresh = await newSession();
        } finally {
          pendingInits--;
        }
        transport = fresh.transport;
      } else {
        jsonRpcError(res, 400, -32000, "Bad Request: no valid session ID provided");
        return;
      }

      const response = await transport.handleRequest(toWebRequest(req, body, abort.signal), { parsedBody: parsed });
      if (fresh && !(fresh.transport.sessionId && sessions.has(fresh.transport.sessionId))) {
        // The initialize was rejected (bad headers, invalid params, ...): nothing will ever reach this server.
        const f = fresh;
        fresh = undefined;
        await disposeDemo(f.transport, f.demo);
      }
      await sendWebResponse(res, response);
    } catch (e) {
      console.error(e);
      if (fresh && !(fresh.transport.sessionId && sessions.has(fresh.transport.sessionId))) {
        await disposeDemo(fresh.transport, fresh.demo);
      }
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal error");
      else res.end();
    }
  });

  return {
    server,
    sessions,
    sweep: (now = Date.now()) => {
      const cutoff = now - idleMs;
      for (const [id, s] of sessions) if (s.lastSeen < cutoff) void closeSession(id, "idle");
    },
    closeAll: async () => {
      await Promise.allSettled([...sessions.keys()].map((id) => closeSession(id, "shutdown")));
    },
  };
}
