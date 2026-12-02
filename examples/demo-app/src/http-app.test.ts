import { request } from "node:http";
import { connect as netConnect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrackOptions } from "@tributary/sdk";
import { createHttpApp, type HttpApp, type HttpAppOptions } from "./http-app.js";
import { createDemoServer, type DemoServer } from "./server.js";

const okFetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
const trackerOpts: TrackOptions = { projectKey: "trib_pk_test", endpoint: "https://ingest.example", fetch: okFetch, onError: () => {} };

const apps: HttpApp[] = [];
afterEach(async () => {
  while (apps.length) {
    const a = apps.pop()!;
    await a.closeAll();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});

async function start(opts: Partial<HttpAppOptions> = {}) {
  const app = createHttpApp({ tracker: trackerOpts, log: () => {}, ...opts });
  apps.push(app);
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", () => r()));
  const port = (app.server.address() as AddressInfo).port;
  return { app, port };
}

type Res = { status: number; body: string; headers: Record<string, string | string[] | undefined> };

/** Raw node:http POST (so an early server response is observed even while the body is still uploading). */
function post(port: number, chunks: Buffer[], headers: Record<string, string>): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/mcp", method: "POST", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      res.on("error", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", reject);
    let i = 0;
    const writeNext = () => {
      while (i < chunks.length) {
        if (req.destroyed) return;
        if (!req.write(chunks[i++]!)) {
          req.once("drain", writeNext);
          return;
        }
      }
      req.end();
    };
    writeNext();
  });
}

/** Raw-socket upload that keeps reading while writing, so a 413 sent mid-upload is seen even if the socket is then reset. */
function rawUpload(port: number, head: string, chunks: Buffer[]): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const sock = netConnect(port, "127.0.0.1");
    let got = "";
    const done = () => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(got)?.[1] ?? 0);
      const head = got.slice(0, got.indexOf("\r\n\r\n"));
      let body = got.slice(head.length + 4);
      if (/transfer-encoding: chunked/i.test(head)) body = body.replace(/^[0-9a-f]+\r\n/i, "").split("\r\n")[0]!;
      resolve({ status, body });
    };
    sock.setEncoding("utf8");
    sock.on("data", (d) => (got += d));
    sock.on("error", () => {});
    sock.on("close", done);
    sock.on("connect", () => {
      sock.write(head);
      let i = 0;
      const next = () => {
        while (i < chunks.length && !sock.destroyed) {
          if (!sock.write(chunks[i++]!)) return void sock.once("drain", next);
        }
        if (!sock.destroyed) sock.end();
      };
      next();
    });
  });
}

const initBody = (id = 1) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1.0.0" } },
  });
const mcpHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };

describe("demo HTTP server limits", () => {
  it("rejects a body over 1 MB with a 413 JSON-RPC error (declared Content-Length)", async () => {
    const { app, port } = await start();
    const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
    const head = `POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${big.length}\r\n\r\n`;
    const res = await rawUpload(port, head, [big]);
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32600 } });
    expect(app.sessions.size).toBe(0);
  });

  it("stops reading a chunked body once it passes the limit and answers 413", async () => {
    const { app, port } = await start({ maxBodyBytes: 64 * 1024 });
    const chunk = Buffer.alloc(16 * 1024, 0x20);
    const framed = Buffer.concat([Buffer.from(`${chunk.length.toString(16)}\r\n`), chunk, Buffer.from("\r\n")]);
    const head = "POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n";
    const res = await rawUpload(port, head, [...Array.from({ length: 512 }, () => framed), Buffer.from("0\r\n\r\n")]);
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32600 } });
    expect(app.sessions.size).toBe(0);
  });

  it("caps live sessions: initialize past the cap gets 503 before a server is created", async () => {
    const created = vi.fn((t: TrackOptions) => createDemoServer({ tracker: t, uiHtml: "<html></html>" }));
    const { app, port } = await start({ maxSessions: 2, createDemo: created });
    for (const id of [1, 2]) {
      const r = await post(port, [Buffer.from(initBody(id))], mcpHeaders);
      expect(r.status).toBe(200);
    }
    expect(app.sessions.size).toBe(2);
    const third = await post(port, [Buffer.from(initBody(3))], mcpHeaders);
    expect(third.status).toBe(503);
    expect(JSON.parse(third.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32000 } });
    expect(created).toHaveBeenCalledTimes(2);
    expect(app.sessions.size).toBe(2);
  });

  it("closes the server and shuts down the tracker when an initialize does not register a session", async () => {
    const made: Array<{ demo: DemoServer; shutdown: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
    const createDemo = (t: TrackOptions) => {
      const demo = createDemoServer({ tracker: t, uiHtml: "<html></html>" });
      const shutdown = vi.spyOn(demo.tracker!, "shutdown");
      const close = vi.spyOn(demo.server, "close");
      made.push({ demo, shutdown, close });
      return demo;
    };
    const { app, port } = await start({ createDemo });
    // Missing the text/event-stream Accept value: the transport rejects the initialize (406).
    const res = await post(port, [Buffer.from(initBody())], { "content-type": "application/json", accept: "application/json" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(app.sessions.size).toBe(0);
    expect(made).toHaveLength(1);
    expect(made[0]!.shutdown).toHaveBeenCalled();
    expect(made[0]!.close).toHaveBeenCalled();
    expect(made[0]!.demo.server.isConnected()).toBe(false);
  });

  it("refreshes lastSeen on requests for an existing session", async () => {
    const { app, port } = await start();
    const r = await post(port, [Buffer.from(initBody())], mcpHeaders);
    const sid = r.headers["mcp-session-id"] as string;
    expect(sid).toBeTruthy();
    const s = app.sessions.get(sid)!;
    s.lastSeen = 0;
    await post(port, [Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))], {
      ...mcpHeaders,
      "mcp-session-id": sid,
      "mcp-protocol-version": "2025-06-18",
    });
    expect(app.sessions.get(sid)!.lastSeen).toBeGreaterThan(0);
    app.sweep();
    expect(app.sessions.has(sid)).toBe(true);
  });
});
