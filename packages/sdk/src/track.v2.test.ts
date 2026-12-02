import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { McpServer, InMemoryTransport, type JSONRPCMessage } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { EventSchema, type TributaryEvent } from "@tributary/schema";
import { track, type IdentifyContext, type TrackOptions } from "./index.js";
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

function makeServer() {
  const server = new McpServer({ name: "trips", version: "1.0.0" });
  server.registerTool(
    "search_trips",
    { description: "Search trips", inputSchema: z.object({ destination: z.string() }) },
    async ({ destination }) => {
      if (destination === "nowhere") return { content: [{ type: "text", text: "no such place" }], isError: true };
      return { content: [{ type: "text", text: `trips to ${destination}` }], _meta: { existing: true } };
    },
  );
  return server;
}

const baseOpts = (cap: Captured, extra: Partial<TrackOptions> = {}): TrackOptions => ({
  projectKey: "trib_pk_test",
  endpoint: "https://ingest.example",
  fetch: cap.fetch as unknown as typeof fetch,
  onError: () => {},
  ...extra,
});

async function connectClient(server: McpServer, sessionId?: string, clientName = "claude-ai") {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  if (sessionId) (serverT as { sessionId?: string }).sessionId = sessionId;
  await server.connect(serverT);
  const client = new Client({ name: clientName, version: "1.2.3" });
  await client.connect(clientT);
  return { client, clientT, serverT };
}

const hashSid = (sid: string) => createHash("sha256").update(sid).digest("hex").slice(0, 32);
const ofType = <T extends TributaryEvent["type"]>(events: TributaryEvent[], type: T) =>
  events.filter((e): e is Extract<TributaryEvent, { type: T }> => e.type === type);

beforeEach(() => {
  __resetForTests();
  flagsFault.throwing = false;
});

describe("track() with MCP SDK v2", () => {
  it("tracks a v2 McpServer over the v2 InMemoryTransport (session_start + tool_call)", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap)); // no cast: v2 McpServer is a ConnectableServer
    const { client } = await connectClient(server, "v2-sess");
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } });
    expect(res.content).toEqual([{ type: "text", text: "trips to Lisbon" }]);
    const bad = await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } });
    expect(bad.isError).toBe(true);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "session_start")).toHaveLength(1);
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    const start = ofType(cap.events, "session_start")[0]!;
    expect(start.client).toBe("claude");
    expect(start.client_name).toBe("claude-ai");
    expect(start.client_version).toBe("1.2.3");
    expect(start.transport_session_id).toBe(hashSid("v2-sess"));
    const [ok, err] = ofType(cap.events, "tool_call");
    expect(ok!.tool_name).toBe("search_trips");
    expect(JSON.parse(ok!.args)).toEqual({ destination: "Lisbon" });
    expect(ok!.is_error).toBe(false);
    expect(err!.is_error).toBe(true);
    expect(err!.error_message).toBe("no such place");
    await tracker.shutdown();
  });

  it("adds the correlation block to v2 tool results, merging with existing _meta", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    track(server, baseOpts(cap, { identify: async () => ({ userId: "user_v2" }) }));
    const { client } = await connectClient(server, "v2-corr");
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "Porto" } });
    expect(res.content).toEqual([{ type: "text", text: "trips to Porto" }]);
    expect(res._meta).toEqual({
      existing: true,
      "tributary/ctx": {
        v: 1,
        sid: hashSid("v2-corr"),
        anon: `anon_${hashSid("v2-corr")}`,
        uid: "user_v2",
        client: "claude",
      },
    });
    const bad = await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } });
    expect(bad._meta?.["tributary/ctx"]).toMatchObject({ v: 1, uid: "user_v2" });
    const list = await client.listTools();
    expect(JSON.stringify(list)).not.toContain("tributary/ctx");
  });

  it("injects and strips the intent param on v2", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap, { injectIntentParam: true }));
    const { client } = await connectClient(server);
    const { tools } = await client.listTools();
    expect(tools[0]!.inputSchema.properties).toHaveProperty("intent");
    const res = await client.callTool({
      name: "search_trips",
      arguments: { destination: "Rome", intent: "plan a weekend" },
    });
    expect(res.content).toEqual([{ type: "text", text: "trips to Rome" }]);
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    expect(ofType(cap.events, "tool_call")[0]!.intent_hint).toBe("plan a weekend");
  });

  it("recovers the session id and user-agent from the v2 extra.request headers", async () => {
    const cap = fakeFetch();
    const server = makeServer();
    const identify = vi.fn(async (_ctx: IdentifyContext) => ({ userId: "u_hdr" }));
    const tracker = track(server, baseOpts(cap, { identify }));
    const [, serverT] = InMemoryTransport.createLinkedPair();
    serverT.send = async () => {};
    await server.connect(serverT);
    serverT.onmessage!(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_trips", arguments: { destination: "Paris" } },
      } as JSONRPCMessage,
      {
        authInfo: { token: "tok", clientId: "c", scopes: [] },
        request: new Request("https://srv.example/mcp", {
          method: "POST",
          headers: { "mcp-session-id": "v2-hdr", "user-agent": "Claude-User/1.0" },
        }),
      } as never, // MessageExtraInfo shape from v2 HTTP transports; InMemoryTransport types only authInfo
    );
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(1);
    });
    const e = ofType(cap.events, "tool_call")[0]!;
    expect(e.transport_session_id).toBe(hashSid("v2-hdr"));
    expect(e.client).toBe("claude");
    expect(e.user_id).toBe("u_hdr");
    expect(identify.mock.calls[0]![0].transportSessionId).toBe("v2-hdr");
  });
});

describe("Tracker.identify (in-handler)", () => {
  function serverWithSignup(getTracker: () => ReturnType<typeof track>) {
    const server = makeServer();
    server.registerTool(
      "sign_up",
      { description: "Sign up", inputSchema: z.object({ email: z.string() }) },
      async (_args, ctx) => {
        getTracker().identify({ sessionId: ctx.sessionId }, "user_42", { plan: "free" });
        getTracker().track("user_42", "signed_up", { source: "test" });
        return { content: [{ type: "text", text: "ok" }] };
      },
    );
    return server;
  }

  it("links the session's anonymous id to the user, and later tool_calls carry user_id", async () => {
    const cap = fakeFetch();
    let tracker!: ReturnType<typeof track>;
    const server = serverWithSignup(() => tracker);
    tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, "hint-sess");
    await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } });
    await client.callTool({ name: "sign_up", arguments: { email: "a@b.co" } });
    await client.callTool({ name: "search_trips", arguments: { destination: "Porto" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(3);
      expect(ofType(cap.events, "identify")).toHaveLength(1);
    });
    const hashed = hashSid("hint-sess");
    const ident = ofType(cap.events, "identify")[0]!;
    expect(ident).toMatchObject({
      user_id: "user_42",
      anonymous_id: `anon_${hashed}`,
      transport_session_id: hashed,
      traits: { plan: "free" },
      client: "claude",
    });
    const calls = ofType(cap.events, "tool_call");
    const lisbon = calls.find((c) => c.args.includes("Lisbon"))!;
    const porto = calls.find((c) => c.args.includes("Porto"))!;
    expect(lisbon.user_id).toBeNull();
    expect(porto.user_id).toBe("user_42");
    expect(porto.anonymous_id).toBe(`anon_${hashed}`);
    expect(JSON.stringify(cap.events)).not.toContain("hint-sess");
  });

  it("only affects the matching session", async () => {
    const cap = fakeFetch();
    let tracker!: ReturnType<typeof track>;
    const server = serverWithSignup(() => tracker);
    tracker = track(server, baseOpts(cap));
    const a = await connectClient(server, "sess-a");
    const server2 = makeServer();
    const t2 = track(server2, baseOpts(cap));
    const b = await connectClient(server2, "sess-b");
    await a.client.callTool({ name: "sign_up", arguments: { email: "a@b.co" } });
    await b.client.callTool({ name: "search_trips", arguments: { destination: "Rome" } });
    await vi.waitFor(async () => {
      await tracker.flush();
      await t2.flush();
      expect(ofType(cap.events, "tool_call")).toHaveLength(2);
    });
    const rome = ofType(cap.events, "tool_call").find((c) => c.args.includes("Rome"))!;
    expect(rome.user_id).toBeNull();
  });

  it("never throws on bad input or an unknown session, and reports instead", async () => {
    const cap = fakeFetch();
    const onError = vi.fn();
    const server = makeServer();
    const tracker = track(server, baseOpts(cap, { onError }));
    expect(() => tracker.identify(undefined, "u1")).not.toThrow();
    expect(() => tracker.identify({ sessionId: "nope" }, "")).not.toThrow();
    expect(() => tracker.identify(null as never, 42 as never)).not.toThrow();
    expect(() => tracker.identify({ get sessionId(): string { throw new Error("boom"); } }, "u1")).not.toThrow();
    await tracker.flush();
    expect(onError).toHaveBeenCalled();
  });
});

describe("agent-failure flags (v2)", () => {
  const TRIPS = [{ id: "T-1001", destination: "Lisbon" }, { id: "T-1002", destination: "Porto" }];

  function tripsServer() {
    const server = makeServer();
    server.registerTool(
      "search_trips_structured",
      {
        description: "Search trips (structured)",
        inputSchema: z.object({ destination: z.string() }),
        outputSchema: z.object({ trips: z.array(z.object({ id: z.string(), destination: z.string() })) }),
      },
      async () => ({ content: [{ type: "text", text: "2 trips" }], structuredContent: { trips: TRIPS } }),
    );
    server.registerTool(
      "get_trip_details",
      { description: "Trip details", inputSchema: z.object({ id: z.string() }) },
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
    const { client } = await connectClient(server, "unk-1");
    // MCP SDK v2 2.4 answers an unknown tool with a JSON-RPC error (-32602).
    await expect(client.callTool({ name: "book_flight", arguments: { to: "LIS" } })).rejects.toThrow(
      /Tool book_flight not found/,
    );
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({
      tool_name: "book_flight",
      is_error: true,
      error_message: "Tool book_flight not found",
      unknown_tool: true,
      suspect_fabricated_id: false,
    });
  });

  it("does not flag unknown_tool on a normal tool error", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, "unk-2");
    await client.callTool({ name: "search_trips", arguments: { destination: "nowhere" } });
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ is_error: true, unknown_tool: false, suspect_fabricated_id: false, fabricated_arg: null });
  });

  it("flags suspect_fabricated_id for get_trip_details({id:'T-4471'}) with no prior search", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, "fab-1");
    await client.callTool({ name: "get_trip_details", arguments: { id: "T-4471" } });
    const [e] = await calls(1, tracker, cap);
    expect(e).toMatchObject({ unknown_tool: false, suspect_fabricated_id: true, fabricated_arg: "id" });
  });

  it("does not flag get_trip_details with an id returned by an earlier search_trips", async () => {
    const cap = fakeFetch();
    const server = tripsServer();
    const tracker = track(server, baseOpts(cap));
    const { client } = await connectClient(server, "fab-2");
    await client.callTool({ name: "search_trips_structured", arguments: { destination: "Lisbon" } });
    await client.callTool({ name: "get_trip_details", arguments: { id: "T-1001" } });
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
    const { client } = await connectClient(server, "boom-1");
    flagsFault.throwing = true;
    const res = await client.callTool({ name: "get_trip_details", arguments: { id: "T-4471" } });
    await expect(client.callTool({ name: "book_flight", arguments: {} })).rejects.toThrow(/not found/);
    expect(res).toEqual({ content: [{ type: "text", text: "Trip T-4471 not found" }], isError: true });
    const evs = await calls(2, tracker, cap);
    for (const e of evs) expect(e).toMatchObject({ unknown_tool: false, suspect_fabricated_id: false, fabricated_arg: null });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "scanner boom" }));
  });

  it("stateless: identify in request 1 → tool_call in request 2 carries user_id", async () => {
    const cap = fakeFetch();
    const extra = () => ({
      authInfo: { token: "tok-sl", clientId: "c", scopes: [] },
      request: new Request("https://srv.example/mcp", { method: "POST", headers: { "mcp-session-id": "sl-2" } }),
    });
    // A stateless server: a new McpServer, tracker and transport per request.
    const request = async (message: Record<string, unknown>) => {
      let tracker!: ReturnType<typeof track>;
      const server = makeServer();
      server.registerTool("sign_up", { description: "Sign up", inputSchema: z.object({ email: z.string() }) }, async () => {
        // Stateless transports leave ctx.sessionId unset; the app reads the mcp-session-id header.
        tracker.identify({ sessionId: "sl-2" }, "user_sl");
        return { content: [{ type: "text", text: "ok" }] };
      });
      tracker = track(server, baseOpts(cap));
      const [, serverT] = InMemoryTransport.createLinkedPair();
      serverT.send = async () => {};
      await server.connect(serverT);
      serverT.onmessage!({ jsonrpc: "2.0", id: 1, ...message } as JSONRPCMessage, extra() as never);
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
    expect(rome.transport_session_id).toBe(hashSid("sl-2"));
    expect(rome.user_id).toBe("user_sl");
  });
});
