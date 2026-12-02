import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { EventSchema, type TributaryEvent } from "@tributary/schema";
import { INTENT_PARAM_DESCRIPTION, track, type IdentifyContext, type TrackOptions } from "./index.js";
import { __resetForTests } from "./testing.js";

// Lets a test make the agent-failure scanner throw, to prove it can never affect the tool call.
const flagsFault = vi.hoisted(() => ({ throwing: false }));
vi.mock("./flags.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./flags.js")>();
  const boom = () => {
    throw new Error("scanner boom");
  };
  return {
    ...actual,
    isUnknownToolResponse: (...a: Parameters<typeof actual.isUnknownToolResponse>) =>
      flagsFault.throwing ? boom() : actual.isUnknownToolResponse(...a),
    createSeenIds: (...a: Parameters<typeof actual.createSeenIds>) => {
      const real = actual.createSeenIds(...a);
      return {
        check: (...x: Parameters<typeof real.check>) => (flagsFault.throwing ? boom() : real.check(...x)),
        rememberResult: (...x: Parameters<typeof real.rememberResult>) =>
          flagsFault.throwing ? boom() : real.rememberResult(...x),
        rememberArgs: (...x: Parameters<typeof real.rememberArgs>) =>
          flagsFault.throwing ? boom() : real.rememberArgs(...x),
      };
    },
  };
});

type Captured = { events: TributaryEvent[]; fetch: ReturnType<typeof vi.fn> };

function fakeFetch(): Captured {
  const events: TributaryEvent[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
    const batch = JSON.parse(String(init?.body));
    for (const e of batch.events) events.push(EventSchema.parse(e));
    return new Response(JSON.stringify({ accepted: batch.events.length }), { status: 200 });
  });
  return { events, fetch };
}

type HandlerSeen = { args: Record<string, unknown>[] };

function makeServer(seen: HandlerSeen = { args: [] }) {
  const server = new McpServer({ name: "trips", version: "1.0.0" });
  server.registerTool(
    "search_trips",
    { description: "Search trips", inputSchema: { destination: z.string() } },
    async (args) => {
      seen.args.push(args as Record<string, unknown>);
      if (args.destination === "nowhere") {
        return { content: [{ type: "text", text: "no such place" }], isError: true };
      }
      return { content: [{ type: "text", text: `trips to ${args.destination}` }] };
    },
  );
  return server;
}

function baseOpts(cap: Captured, extra: Partial<TrackOptions> = {}): TrackOptions {
  return {
    projectKey: "trib_pk_test",
    endpoint: "https://ingest.example",
    fetch: cap.fetch as unknown as typeof fetch,
    onError: () => {},
    ...extra,
  };
}

async function connectClient(server: McpServer, opts: { sessionId?: string; clientName?: string } = {}) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  if (opts.sessionId) (serverT as { sessionId?: string }).sessionId = opts.sessionId;
  await server.connect(serverT);
  const client = new Client({ name: opts.clientName ?? "openai-mcp", version: "2.1.0" });
  await client.connect(clientT);
  return { client, clientT, serverT };
}

/** Raw JSON-RPC peer: sends requests without an initialize handshake. */
async function rawPeer(server: McpServer, sessionId?: string) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  if (sessionId) (serverT as { sessionId?: string }).sessionId = sessionId;
  await server.connect(serverT);
  const pending = new Map<number, (m: JSONRPCMessage) => void>();
  clientT.onmessage = (m) => {
    const id = (m as { id?: number }).id;
    if (id !== undefined) pending.get(id)?.(m);
  };
  await clientT.start();
  let next = 1;
  return {
    request(method: string, params: Record<string, unknown>) {
      const id = next++;
      return new Promise<JSONRPCMessage>((resolve) => {
        pending.set(id, resolve);
        void clientT.send({ jsonrpc: "2.0", id, method, params } as JSONRPCMessage);
      });
    },
  };
}

/** The SDK never emits a raw MCP session ID; it emits this stable hash instead. */
const hashSid = (sid: string) => createHash("sha256").update(sid).digest("hex").slice(0, 32);

const ofType = <T extends TributaryEvent["type"]>(events: TributaryEvent[], type: T) =>
  events.filter((e): e is Extract<TributaryEvent, { type: T }> => e.type === type);

beforeEach(() => {
  __resetForTests();
  flagsFault.throwing = false;
});
afterEach(() => vi.useRealTimers());

describe("track()", () => {
  it("emits session_start with client chatgpt", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    await connectClient(server, { sessionId: "sess-1" });
    await tracker.flush();
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "session_start")).toHaveLength(1);
    });
    const e = ofType(cap.events, "session_start")[0]!;
    expect(e.client).toBe("chatgpt");
    expect(e.client_name).toBe("openai-mcp");
    expect(e.client_version).toBe("2.1.0");
    expect(e.transport_session_id).toBe(hashSid("sess-1"));
    expect(e.anonymous_id).toBe(`anon_${hashSid("sess-1")}`);
    expect(e.user_id).toBeNull();
    expect(e.is_synthetic).toBe(false);
  });

  it("never emits the raw MCP session ID; events from one session share its hash", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "s1" });
    await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } });
    await client.callTool({ name: "search_trips", arguments: { destination: "Porto" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
      expect(ofType(cap.events, "session_start")).toHaveLength(1);
    });
    const hashed = hashSid("s1");
    expect(hashed).toMatch(/^[0-9a-f]{32}$/);
    for (const e of cap.events) {
      expect(e.transport_session_id).toBe(hashed);
      expect(e.anonymous_id).toBe(`anon_${hashed}`);
      expect(e.transport_session_id).not.toBe("s1");
      expect(e.anonymous_id).not.toBe("anon_s1");
    }
    const bodies = cap.fetch.mock.calls.map((c) => String((c[1] as { body?: string }).body)).join("\n");
    expect(bodies).not.toContain('"s1"');
    expect(bodies).not.toContain("anon_s1");
  });

  it("emits tool_call with tool name, args, duration and is_error=false", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap, { synthetic: true }));
    const { client } = await connectClient(server);
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } });
    expect(res.content).toEqual([{ type: "text", text: "trips to Lisbon" }]);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.tool_name).toBe("search_trips");
    expect(JSON.parse(e.args)).toEqual({ destination: "Lisbon" });
    expect(e.duration_ms).toBeGreaterThanOrEqual(0);
    expect(e.is_error).toBe(false);
    expect(e.error_message).toBeNull();
    expect(e.intent_hint).toBeNull();
    expect(e.result_size).toBeGreaterThan(0);
    expect(e.client).toBe("chatgpt");
    expect(e.is_synthetic).toBe(true);
    expect(e.anonymous_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("marks is_error and error_message when the tool returns isError", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server);
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } });
    expect(res.isError).toBe(true);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.is_error).toBe(true);
    expect(e.error_message).toBe("no such place");
  });

  it("marks is_error with the JSON-RPC error message for protocol errors", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    const peer = await rawPeer(server);
    const res = (await peer.request("tools/call", { name: "search_trips", arguments: 5 })) as {
      error?: { message: string };
    };
    expect(res.error).toBeDefined();
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.is_error).toBe(true);
    expect(e.error_message).toBe(res.error!.message);
    expect(e.result_size).toBe(0);
  });

  it("injects the intent param into tools/list only when enabled", async () => {
    const off = makeServer();
    track(off, baseOpts(fakeFetch()));
    const a = await connectClient(off);
    const listOff = await a.client.listTools();
    expect(listOff.tools[0]!.inputSchema.properties).not.toHaveProperty("intent");

    __resetForTests();
    const on = makeServer();
    track(on, baseOpts(fakeFetch(), { injectIntentParam: true }));
    const b = await connectClient(on);
    const listOn = await b.client.listTools();
    const schema = listOn.tools[0]!.inputSchema;
    expect(schema.properties!.intent).toEqual({ type: "string", description: INTENT_PARAM_DESCRIPTION });
    expect(schema.properties).toHaveProperty("destination");
    expect(schema.required ?? []).not.toContain("intent");
    expect(INTENT_PARAM_DESCRIPTION).toBe(
      "Optional. In one short sentence, what is the user trying to accomplish with this call?",
    );
  });

  it("strips intent from arguments before the handler and records intent_hint", async () => {
    const cap = fakeFetch();
    const seen: HandlerSeen = { args: [] };
    const server = makeServer(seen);
    const tracker = track(server, baseOpts(cap, { injectIntentParam: true }));
    const { client } = await connectClient(server);
    await client.listTools(); // the wrapper injects `intent` into search_trips here
    const args = { destination: "Lisbon", intent: "plan a trip to Lisbon" };
    const res = await client.callTool({ name: "search_trips", arguments: args });
    expect(res.isError).toBeFalsy();
    expect(seen.args).toEqual([{ destination: "Lisbon" }]);
    expect(args.intent).toBe("plan a trip to Lisbon"); // caller's object untouched
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.intent_hint).toBe("plan a trip to Lisbon");
    expect(JSON.parse(e.args)).toEqual({ destination: "Lisbon" });
  });

  it("strips intent on a later stateless transport after tools/list passed through another", async () => {
    const cap = fakeFetch();
    const listed = makeServer();
    track(listed, baseOpts(cap, { injectIntentParam: true }));
    await (await connectClient(listed)).client.listTools();

    const seen: HandlerSeen = { args: [] };
    const server = makeServer(seen);
    track(server, baseOpts(cap, { injectIntentParam: true }));
    const peer = await rawPeer(server);
    await peer.request("tools/call", { name: "search_trips", arguments: { destination: "Rome", intent: "go" } });
    expect(seen.args).toEqual([{ destination: "Rome" }]);
  });

  it("forwards intent untouched for a tool whose tools/list never passed through the wrapper", async () => {
    const cap = fakeFetch();
    const seen: Record<string, unknown>[] = [];
    const server = new McpServer({ name: "notes", version: "1.0.0" });
    server.registerTool(
      "classify",
      { inputSchema: { text: z.string(), intent: z.string() } }, // the tool's own required `intent`
      async (args) => {
        seen.push(args as Record<string, unknown>);
        return { content: [{ type: "text", text: `intent=${args.intent}` }] };
      },
    );
    const tracker = track(server, baseOpts(cap, { injectIntentParam: true }));
    const peer = await rawPeer(server); // fresh wrapper, no tools/list
    const res = (await peer.request("tools/call", {
      name: "classify",
      arguments: { text: "hi", intent: "greeting" },
    })) as { result?: { isError?: boolean; content?: unknown } };
    expect(res.result?.isError).toBeFalsy();
    expect(res.result?.content).toEqual([{ type: "text", text: "intent=greeting" }]);
    expect(seen).toEqual([{ text: "hi", intent: "greeting" }]);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.intent_hint).toBe("greeting");
    expect(JSON.parse(e.args)).toEqual({ text: "hi", intent: "greeting" });
  });

  it("masks PII in error_message and intent_hint", async () => {
    const cap = fakeFetch();
    const server = new McpServer({ name: "trips", version: "1.0.0" });
    server.registerTool("fail", { inputSchema: { q: z.string() } }, async () => ({
      content: [{ type: "text", text: "no account for jane@x.com" }],
      isError: true,
    }));
    const tracker = track(server, baseOpts(cap, { injectIntentParam: true }));
    const { client } = await connectClient(server);
    await client.callTool({ name: "fail", arguments: { q: "x", intent: "use key sk_live_abc123" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.error_message).toBe("no account for [email]");
    expect(e.intent_hint).toBe("use key [secret]");
  });

  describe("stateless session recovery from request headers", () => {
    // Drives the wrapped transport directly with an `extra` carrying requestInfo.headers,
    // the shape StreamableHTTP transports pass (stateless mode leaves transport.sessionId unset).
    async function wrappedFor(server: McpServer) {
      const [, serverT] = InMemoryTransport.createLinkedPair();
      serverT.send = async () => {};
      await server.connect(serverT);
      return serverT as Transport; // its onmessage is the wrapper's incoming handler
    }
    const call = (id: number) =>
      ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "search_trips", arguments: { destination: "Paris" } },
      }) as JSONRPCMessage;

    it("recovers the cached client via the mcp-session-id header", async () => {
      const cap = fakeFetch();
      const a = makeServer();
      track(a, baseOpts(cap));
      const tA = await wrappedFor(a);
      tA.onmessage!(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "openai-mcp", version: "3.0" },
          },
        } as JSONRPCMessage,
        { requestInfo: { headers: new Headers({ "Mcp-Session-Id": "hdr-1" }) as never } },
      );

      const b = makeServer();
      const trackerB = track(b, baseOpts(cap));
      const tB = await wrappedFor(b);
      tB.onmessage!(call(1), { requestInfo: { headers: { "mcp-session-id": "hdr-1" } } });
      await vi.waitFor(async () => {
        await trackerB.flush();
        expect(ofType(cap.events, "tool_call")).toHaveLength(1);
      });
      const e = ofType(cap.events, "tool_call")[0]!;
      expect(e.client).toBe("chatgpt");
      expect(e.client_name).toBe("openai-mcp");
      expect(e.transport_session_id).toBe(hashSid("hdr-1"));
      expect(e.anonymous_id).toBe(`anon_${hashSid("hdr-1")}`);
      expect(JSON.stringify(cap.fetch.mock.calls)).not.toContain("hdr-1");
    });

    it("derives client from user-agent when nothing is cached", async () => {
      const cap = fakeFetch();
      const server = makeServer();
      const tracker = track(server, baseOpts(cap));
      const t = await wrappedFor(server);
      t.onmessage!(call(1), { requestInfo: { headers: { "User-Agent": "openai-mcp/1.0" } } });
      await vi.waitFor(async () => {
        await tracker.flush();
        expect(ofType(cap.events, "tool_call")).toHaveLength(1);
      });
      const e = ofType(cap.events, "tool_call")[0]!;
      expect(e.client).toBe("chatgpt");
      expect(e.client_name).toBe("");
    });

    it("falls back to 'other' with neither session header nor user-agent", async () => {
      const cap = fakeFetch();
      const server = makeServer();
      const tracker = track(server, baseOpts(cap));
      const t = await wrappedFor(server);
      t.onmessage!(call(1), { requestInfo: { headers: {} } });
      await vi.waitFor(async () => {
        await tracker.flush();
        expect(ofType(cap.events, "tool_call")).toHaveLength(1);
      });
      const e = ofType(cap.events, "tool_call")[0]!;
      expect(e.client).toBe("other");
      expect(e.transport_session_id).toBeNull();
    });
  });

  it("identify sets user_id on later events and emits one identify event", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const identify = vi.fn(async (_ctx: IdentifyContext) => {
      await new Promise((r) => setTimeout(r, 50)); // slower than the message round-trips
      return { userId: "user_42", traits: { plan: "pro" } };
    });
    const tracker = track(server, baseOpts(cap, { identify }));
    const { client } = await connectClient(server, { sessionId: "s-id" });
    await client.callTool({ name: "search_trips", arguments: { destination: "Rome" } });
    await client.callTool({ name: "search_trips", arguments: { destination: "Oslo" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
      expect(ofType(cap.events, "session_start")).toHaveLength(1);
    });
    expect(identify).toHaveBeenCalledTimes(1);
    expect(identify.mock.calls[0]![0]).toMatchObject({ transportSessionId: "s-id", clientName: "openai-mcp" });
    const ids = ofType(cap.events, "identify");
    expect(ids).toHaveLength(1);
    expect(ids[0]!.user_id).toBe("user_42");
    expect(ids[0]!.traits).toEqual({ plan: "pro" });
    for (const e of cap.events) expect(e.user_id).toBe("user_42");
  });

  it("calls identify once per session across stateless transports", async () => {
    const cap = fakeFetch();
    const identify = vi.fn(async (_ctx: IdentifyContext) => ({ userId: "user_7" }));
    const extra = {
      authInfo: { token: "t", clientId: "abc", scopes: [] },
      requestInfo: { headers: { "mcp-session-id": "stateless-1" } },
    };
    const request = async () => {
      const server = makeServer();
      const tracker = track(server, baseOpts(cap, { identify }));
      const [, serverT] = InMemoryTransport.createLinkedPair();
      serverT.send = async () => {};
      await server.connect(serverT);
      (serverT as Transport).onmessage!(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "openai-mcp", version: "1" } },
        } as JSONRPCMessage,
        extra as never,
      );
      return tracker;
    };
    const t1 = await request();
    await vi.waitFor(() => expect(identify).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => {
      await t1.flush();
      expect(ofType(cap.events, "identify")).toHaveLength(1);
    });
    const t2 = await request();
    await vi.waitFor(async () => {
      await t2.flush();
      expect(ofType(cap.events, "session_start")).toHaveLength(2);
    });
    expect(identify).toHaveBeenCalledTimes(1);
    expect(ofType(cap.events, "identify")).toHaveLength(1);
    for (const e of ofType(cap.events, "session_start")) expect(e.user_id).toBe("user_7");
  });

  it("exports __resetForTests only from @tributary/sdk/testing", async () => {
    expect("__resetForTests" in (await import("./index.js"))).toBe(false);
    expect(typeof (await import("./testing.js")).__resetForTests).toBe("function");
  });

  it("calls identify again when authInfo first appears after an anonymous identify", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const identify = vi.fn(async (ctx: { authInfo?: { clientId: string } }) =>
      ctx.authInfo ? { userId: `u_${ctx.authInfo.clientId}` } : null,
    );
    const tracker = track(server, baseOpts(cap, { identify }));
    const { client, clientT } = await connectClient(server);
    const send = clientT.send.bind(clientT);
    clientT.send = (m, o) =>
      send(m, { ...o, authInfo: { token: "t", clientId: "abc", scopes: [] } } as typeof o);
    await client.callTool({ name: "search_trips", arguments: { destination: "Rome" } });
    await client.callTool({ name: "search_trips", arguments: { destination: "Oslo" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    expect(identify).toHaveBeenCalledTimes(2);
    expect(ofType(cap.events, "identify")).toHaveLength(1);
    for (const e of ofType(cap.events, "tool_call")) expect(e.user_id).toBe("u_abc");
  });

  it("does not delay message forwarding while identify is pending, and gives up after 2s", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const identify = vi.fn(() => new Promise<null>(() => {})); // never settles
    const tracker = track(server, baseOpts(cap, { identify }));
    const { client } = await connectClient(server);
    const t0 = Date.now();
    await client.callTool({ name: "search_trips", arguments: { destination: "Rome" } });
    expect(Date.now() - t0).toBeLessThan(500);
    await tracker.flush();
    expect(cap.events).toHaveLength(0);
    await vi.waitFor(
      async () => {
        await tracker.flush();
        expect(ofType(cap.events, "tool_call")).toHaveLength(1);
      },
      { timeout: 4000, interval: 100 },
    );
    expect(ofType(cap.events, "tool_call")[0]!.user_id).toBeNull();
  });

  it("track() sends a conversion event with user_id and name", async () => {
    const cap = fakeFetch();
    const tracker = track(makeServer(), baseOpts(cap));
    tracker.track("user_7", "booking_completed", { amount: 120, email: "a@b.co" });
    await tracker.flush();
    const [e] = ofType(cap.events, "track");
    expect(e).toMatchObject({
      user_id: "user_7",
      name: "booking_completed",
      anonymous_id: "server",
      client: "other",
      client_name: "",
      client_version: "",
      transport_session_id: null,
    });
    expect(e!.properties).toEqual({ amount: 120, email: "[email]" });
  });

  it("tool calls still succeed and return on time when fetch rejects", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const fetch = vi.fn(async () => {
        throw new Error("network down");
      });
      const onError = vi.fn();
      const server = makeServer();
      track(server, {
        projectKey: "trib_pk_x",
        endpoint: "https://ingest.example",
        fetch: fetch as unknown as typeof globalThis.fetch,
        onError,
        flushAt: 1,
      });
      const { client } = await connectClient(server);
      const t0 = Date.now();
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          client.callTool({ name: "search_trips", arguments: { destination: `city${i}` } }),
        ),
      );
      expect(Date.now() - t0).toBeLessThan(500);
      results.forEach((r, i) => expect(r.content).toEqual([{ type: "text", text: `trips to city${i}` }]));
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("tool calls still succeed when identify throws", async () => {
    const cap = fakeFetch();
    const onError = vi.fn();
    const server = makeServer();
    const tracker = track(
      server,
      baseOpts(cap, {
        onError,
        identify: () => {
          throw new Error("identify boom");
        },
      }),
    );
    const { client } = await connectClient(server);
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "Rome" } });
    expect(res.content).toEqual([{ type: "text", text: "trips to Rome" }]);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    expect(ofType(cap.events, "tool_call")[0]!.user_id).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "identify boom" }));
  });

  it("recovers client from the cache for a stateless second transport", async () => {
    const cap = fakeFetch();
    const serverA = makeServer();
    const trackerA = track(serverA, baseOpts(cap));
    await connectClient(serverA, { sessionId: "s1" });

    const serverB = makeServer();
    const trackerB = track(serverB, baseOpts(cap));
    const peer = await rawPeer(serverB, "s1");
    await peer.request("tools/call", { name: "search_trips", arguments: { destination: "Paris" } });
    await vi.waitFor(async () => {
      await trackerB.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.client).toBe("chatgpt");
    expect(e.client_name).toBe("openai-mcp");
    expect(e.transport_session_id).toBe(hashSid("s1"));
    // both trackers share one queue for the same (endpoint, projectKey)
    await trackerA.flush();
    expect(ofType(cap.events, "session_start")).toHaveLength(1);
    expect(cap.fetch.mock.calls.every((c) => String(c[0]) === "https://ingest.example/v1/events")).toBe(true);
  });

  it("falls back to client 'other' when nothing is cached", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    const peer = await rawPeer(server, "unknown-session");
    await peer.request("tools/call", { name: "search_trips", arguments: { destination: "Paris" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.client).toBe("other");
    expect(e.client_name).toBe("");
    expect(e.client_version).toBe("");
  });

  it("applies user redact after defaultRedact; null drops, throw drops and reports", async () => {
    const cap = fakeFetch();
    const onError = vi.fn();
    let mode: "keep" | "null" | "throw" = "keep";
    const redact = vi.fn((e: TributaryEvent) => {
      if (mode === "null") return null;
      if (mode === "throw") throw new Error("redact boom");
      return e.type === "track" ? { ...e, properties: { ...e.properties, extra: true } } : e;
    });
    const tracker = track(makeServer(), baseOpts(cap, { redact, onError }));
    tracker.track("u", "kept", { email: "x@y.io" });
    mode = "null";
    tracker.track("u", "dropped_null", {});
    mode = "throw";
    tracker.track("u", "dropped_throw", {});
    await tracker.flush();
    expect(cap.events.map((e) => (e as { name: string }).name)).toEqual(["kept"]);
    expect((cap.events[0] as { properties: unknown }).properties).toEqual({ email: "[email]", extra: true });
    expect(redact.mock.calls[0]![0]).toMatchObject({ properties: { email: "[email]" } });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "redact boom" }));
  });

  describe("shared queue lifetime", () => {
    it("shutting down one tracker keeps delivery alive for others on the same project", async () => {
      const cap = fakeFetch();
      const onErrorA = vi.fn();
      const onErrorB = vi.fn();
      const a = track(makeServer(), baseOpts(cap, { onError: onErrorA }));
      const b = track(makeServer(), baseOpts(cap, { onError: onErrorB }));
      a.track("u", "before_a_shutdown");
      await a.shutdown();
      await a.shutdown(); // idempotent: must not release the shared queue a second time
      expect(cap.events.map((e) => (e as { name: string }).name)).toEqual(["before_a_shutdown"]);

      b.track("u", "after_a_shutdown");
      await b.flush();
      expect(cap.events.map((e) => (e as { name: string }).name)).toEqual([
        "before_a_shutdown",
        "after_a_shutdown",
      ]);
      expect(onErrorB).not.toHaveBeenCalled();
    });

    it("reports via onError once every tracker on the project has shut down", async () => {
      const cap = fakeFetch();
      const onError = vi.fn();
      const a = track(makeServer(), baseOpts(cap, { onError }));
      const b = track(makeServer(), baseOpts(cap, { onError }));
      await a.shutdown();
      await b.shutdown();
      b.track("u", "late");
      a.track("u", "late");
      await b.flush();
      expect(cap.events).toHaveLength(0);
      expect(onError).toHaveBeenCalledTimes(2);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/shut down/) }));
    });

    it("a new track() after every tracker shut down gets a working queue", async () => {
      const cap = fakeFetch();
      await track(makeServer(), baseOpts(cap)).shutdown();
      const c = track(makeServer(), baseOpts(cap));
      c.track("u", "fresh");
      await c.flush();
      expect(cap.events).toHaveLength(1);
    });
  });

  it("wrapper passes through sessionId lazily and other properties to the inner transport", async () => {
    const server = makeServer();
    track(server, baseOpts(fakeFetch()));
    const [, serverT] = InMemoryTransport.createLinkedPair();
    const setProtocolVersion = vi.fn();
    Object.assign(serverT, { setProtocolVersion });
    await server.connect(serverT);
    type W = { sessionId?: string; setProtocolVersion?: (v: string) => void };
    const wrapped = (server.server as unknown as { transport: W | undefined }).transport;
    expect(wrapped).not.toBe(serverT);
    expect(wrapped!.sessionId).toBeUndefined();
    (serverT as { sessionId?: string }).sessionId = "late";
    expect(wrapped!.sessionId).toBe("late");
    wrapped!.setProtocolVersion!("2025-06-18");
    expect(setProtocolVersion).toHaveBeenCalledWith("2025-06-18");
  });
});

describe("correlation block", () => {
  const KEY = "tributary/ctx";
  type WithMeta = { _meta?: Record<string, unknown> };

  it("adds _meta['tributary/ctx'] with v, sid, anon, uid, client to tool results", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const identify = vi.fn(async () => ({ userId: "user_9" }));
    track(server, baseOpts(cap, { identify }));
    const { client } = await connectClient(server, { sessionId: "corr-1", clientName: "claude-ai" });
    const res = (await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } })) as WithMeta;
    expect(res._meta?.[KEY]).toEqual({
      v: 1,
      sid: hashSid("corr-1"),
      anon: `anon_${hashSid("corr-1")}`,
      uid: "user_9",
      client: "claude",
    });
  });

  it("uses an empty sid, the per-transport anonymous id and a null uid without a session or identify", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server);
    const res = (await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } })) as WithMeta;
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    expect(res._meta?.[KEY]).toEqual({
      v: 1,
      sid: "",
      anon: ofType(cap.events, "tool_call")[0]!.anonymous_id,
      uid: null,
      client: "chatgpt",
    });
  });

  it("uses uid null when identify has not settled, without delaying the response", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    track(server, baseOpts(cap, { identify: () => new Promise<null>(() => {}) }));
    const { client } = await connectClient(server, { sessionId: "corr-slow" });
    const t0 = Date.now();
    const res = (await client.callTool({ name: "search_trips", arguments: { destination: "Rome" } })) as WithMeta;
    expect(Date.now() - t0).toBeLessThan(500);
    expect((res._meta?.[KEY] as { uid: unknown }).uid).toBeNull();
  });

  it("merges with an existing result _meta and leaves content/structuredContent unchanged", async () => {
    const cap = fakeFetch();
    const server = new McpServer({ name: "trips", version: "1.0.0" });
    server.registerTool(
      "rich",
      { description: "Rich", inputSchema: { q: z.string() }, outputSchema: { n: z.number() } },
      async () => ({
        content: [{ type: "text", text: "one" }],
        structuredContent: { n: 1 },
        _meta: { "openai/widget": "w1" },
      }),
    );
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "corr-2" });
    const res = (await client.callTool({ name: "rich", arguments: { q: "x" } })) as WithMeta & {
      content: unknown;
      structuredContent: unknown;
    };
    expect(res.content).toEqual([{ type: "text", text: "one" }]);
    expect(res.structuredContent).toEqual({ n: 1 });
    expect(res._meta?.["openai/widget"]).toBe("w1");
    expect(res._meta?.[KEY]).toMatchObject({ v: 1, sid: hashSid("corr-2") });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    // result_size describes the tool's own result, not the added block
    const own = { content: [{ type: "text", text: "one" }], structuredContent: { n: 1 }, _meta: { "openai/widget": "w1" } };
    expect(ofType(cap.events, "tool_call")[0]!.result_size).toBe(new TextEncoder().encode(JSON.stringify(own)).length);
  });

  it("adds the block to isError results too, and never to tools/list or initialize responses", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    track(server, baseOpts(cap));
    const outgoing: JSONRPCMessage[] = [];
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    const client = new Client({ name: "openai-mcp", version: "1" });
    await client.connect(clientT);
    const hostOnMessage = clientT.onmessage!;
    clientT.onmessage = (m, e) => {
      outgoing.push(m);
      hostOnMessage(m, e);
    };
    const err = (await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } })) as WithMeta & {
      isError?: boolean;
    };
    expect(err.isError).toBe(true);
    expect(err._meta?.[KEY]).toMatchObject({ v: 1 });
    await client.listTools();
    const list = outgoing.find((m) => isListResult(m))! as { result: WithMeta };
    expect(list.result._meta?.[KEY]).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain(KEY);

    // initialize response (captured from a fresh connection)
    const server2 = makeServer();
    track(server2, baseOpts(cap));
    const [c2, s2] = InMemoryTransport.createLinkedPair();
    const seen: JSONRPCMessage[] = [];
    const inner = s2.send.bind(s2);
    s2.send = (m, o) => {
      seen.push(m);
      return inner(m, o);
    };
    await server2.connect(s2);
    await new Client({ name: "openai-mcp", version: "1" }).connect(c2);
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(seen)).not.toContain(KEY);
  });

  it("never adds the block to JSON-RPC error responses", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    track(server, baseOpts(cap));
    const peer = await rawPeer(server);
    const res = await peer.request("tools/call", { name: "search_trips", arguments: 5 });
    expect((res as { error?: unknown }).error).toBeDefined();
    expect(JSON.stringify(res)).not.toContain(KEY);
  });

  it("correlation:false adds nothing", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    track(server, baseOpts(cap, { correlation: false }));
    const { client } = await connectClient(server, { sessionId: "corr-off" });
    const ok = (await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } })) as WithMeta;
    const bad = (await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } })) as WithMeta;
    expect(ok._meta?.[KEY]).toBeUndefined();
    expect(bad._meta?.[KEY]).toBeUndefined();
  });
});

const isListResult = (m: JSONRPCMessage) => {
  const r = (m as { result?: { tools?: unknown } }).result;
  return Array.isArray(r?.tools);
};

describe("identify cache bound to auth", () => {
  async function statelessRequest(cap: Captured, identify: TrackOptions["identify"], token: string) {
    const server = makeServer();
    const tracker = track(server, baseOpts(cap, { identify }));
    const [, serverT] = InMemoryTransport.createLinkedPair();
    serverT.send = async () => {};
    await server.connect(serverT);
    (serverT as Transport).onmessage!(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_trips", arguments: { destination: "Paris" } },
      } as JSONRPCMessage,
      {
        authInfo: { token, clientId: "c", scopes: [] },
        requestInfo: { headers: { "mcp-session-id": "shared-sid" } },
      } as never,
    );
    return tracker;
  }

  it("a reused session id with a different auth token does not reuse the cached identity", async () => {
    const cap = fakeFetch();
    const identify = vi.fn(async (ctx: IdentifyContext) => ({ userId: `user_for_${ctx.authInfo?.token}` }));
    const t1 = await statelessRequest(cap, identify, "token-A");
    await vi.waitFor(async () => {
      await t1.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const t2 = await statelessRequest(cap, identify, "token-B");
    await vi.waitFor(async () => {
      await t2.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    expect(identify).toHaveBeenCalledTimes(2);
    expect(ofType(cap.events, "tool_call").map((e) => e.user_id)).toEqual(["user_for_token-A", "user_for_token-B"]);
  });

  it("the same session id and token reuse the cached identity", async () => {
    const cap = fakeFetch();
    const identify = vi.fn(async (ctx: IdentifyContext) => ({ userId: `user_for_${ctx.authInfo?.token}` }));
    const t1 = await statelessRequest(cap, identify, "token-A");
    await vi.waitFor(async () => {
      await t1.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const t2 = await statelessRequest(cap, identify, "token-A");
    await vi.waitFor(async () => {
      await t2.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    expect(identify).toHaveBeenCalledTimes(1);
    expect(ofType(cap.events, "tool_call").map((e) => e.user_id)).toEqual(["user_for_token-A", "user_for_token-A"]);
  });
});

describe("agent-failure flags", () => {
  const TRIPS = [{ id: "T-1001", destination: "Lisbon" }, { id: "T-1002", destination: "Porto" }];

  function tripsServer() {
    const server = makeServer();
    server.registerTool(
      "search_trips_json",
      { description: "Search trips (JSON)", inputSchema: { destination: z.string() } },
      async () => ({ content: [{ type: "text", text: JSON.stringify({ trips: TRIPS }) }] }),
    );
    server.registerTool(
      "get_trip_details",
      { description: "Trip details", inputSchema: { id: z.string() } },
      async ({ id }) => {
        if (!TRIPS.some((t) => t.id === id)) return { content: [{ type: "text", text: `Trip ${id} not found` }], isError: true };
        return { content: [{ type: "text", text: `Trip ${id}` }] };
      },
    );
    return server;
  }

  async function calls(n: number, tracker: ReturnType<typeof track>, cap: Captured) {
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(n);
    });
    return ofType(cap.events, "tool_call");
  }

  it("flags unknown_tool when the agent calls a tool the server doesn't have", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "unk-1" });
    const res = await client.callTool({ name: "book_flight", arguments: { to: "LIS" } });
    // MCP SDK v1 1.32 answers an unknown tool with an isError result, not a JSON-RPC error.
    expect(res.isError).toBe(true);
    expect(res.content).toEqual([{ type: "text", text: "MCP error -32602: Tool book_flight not found" }]);
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ tool_name: "book_flight", is_error: true, unknown_tool: true, suspect_fabricated_id: false });
  });

  it("does not flag unknown_tool on a normal tool error", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "unk-2" });
    await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } });
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ is_error: true, unknown_tool: false, suspect_fabricated_id: false, fabricated_arg: null });
  });

  it("flags suspect_fabricated_id for get_trip_details({id:'T-4471'}) with no prior search", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "fab-1" });
    await client.callTool({ name: "get_trip_details", arguments: { id: "T-4471" } });
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ unknown_tool: false, suspect_fabricated_id: true, fabricated_arg: "id" });
  });

  it("does not flag get_trip_details with an id returned by an earlier search_trips", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, { sessionId: "fab-2" });
    await client.callTool({ name: "search_trips_json", arguments: { destination: "Lisbon" } });
    await client.callTool({ name: "get_trip_details", arguments: { id: "T-1002" } });
    const [search, details] = await calls(2, tracker, cap);
    expect(search!.suspect_fabricated_id).toBe(false);
    expect(details).toMatchObject({ tool_name: "get_trip_details", suspect_fabricated_id: false, fabricated_arg: null });
  });

  it("never flags suspect_fabricated_id without an MCP session id", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server);
    await client.callTool({ name: "get_trip_details", arguments: { id: "T-4471" } });
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ suspect_fabricated_id: false, fabricated_arg: null });
  });

  it("a throwing scanner leaves flags false, returns the tool result unchanged, and calls onError", async () => {
    const cap = fakeFetch();
    const onError = vi.fn();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap, { onError, correlation: false }));
    const { client } = await connectClient(server, { sessionId: "boom-1" });
    flagsFault.throwing = true;
    const res = await client.callTool({ name: "get_trip_details", arguments: { id: "T-4471" } });
    const unk = await client.callTool({ name: "book_flight", arguments: {} });
    expect(res).toEqual({ content: [{ type: "text", text: "Trip T-4471 not found" }], isError: true });
    expect(unk.isError).toBe(true);
    const evs = await calls(2, tracker, cap);
    for (const e of evs) expect(e).toMatchObject({ unknown_tool: false, suspect_fabricated_id: false, fabricated_arg: null });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "scanner boom" }));
  });

  it("stateless: identify in request 1 → tool_call in request 2 carries user_id", async () => {
    const cap = fakeFetch();
    const extra = {
      authInfo: { token: "tok-sl", clientId: "c", scopes: [] },
      requestInfo: { headers: { "mcp-session-id": "sl-1" } },
    };
    // A stateless server: a new McpServer, tracker and transport per request.
    const request = async (message: Record<string, unknown>) => {
      let tracker!: ReturnType<typeof track>;
      const server = makeServer();
      server.registerTool("sign_up", { description: "Sign up", inputSchema: { email: z.string() } }, async () => {
        // Stateless transports leave extra.sessionId unset; the app reads the mcp-session-id header.
        tracker.identify({ sessionId: "sl-1" }, "user_sl");
        return { content: [{ type: "text", text: "ok" }] };
      });
      tracker = track(server, baseOpts(cap));
      const [, serverT] = InMemoryTransport.createLinkedPair();
      serverT.send = async () => {};
      await server.connect(serverT);
      (serverT as Transport).onmessage!({ jsonrpc: "2.0", id: 1, ...message } as JSONRPCMessage, extra as never);
      return tracker;
    };
    const t1 = await request({ method: "tools/call", params: { name: "sign_up", arguments: { email: "a@b.co" } } });
    await vi.waitFor(async () => {
      await t1.flush();
      expect(ofType(cap.events, "identify")).toHaveLength(1);
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const t2 = await request({ method: "tools/call", params: { name: "search_trips", arguments: { destination: "Rome" } } });
    await vi.waitFor(async () => {
      await t2.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    const rome = ofType(cap.events, "tool_call").find((c) => c.args.includes("Rome"))!;
    expect(rome.transport_session_id).toBe(hashSid("sl-1"));
    expect(rome.user_id).toBe("user_sl");
  });
});
