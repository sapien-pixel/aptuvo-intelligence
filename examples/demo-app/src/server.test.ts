import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createDemoServer, UI_RESOURCE_URI } from "./server.js";
import { DESTINATIONS, TRIPS } from "./data/trips.js";

type Sent = { type: string; [k: string]: unknown };

function fakeFetch() {
  const events: Sent[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
    const batch = JSON.parse(String(init?.body));
    events.push(...batch.events);
    return new Response(JSON.stringify({ accepted: batch.events.length }), { status: 200 });
  });
  return { events, fetch: fetch as unknown as typeof globalThis.fetch };
}

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

async function connect(opts?: Parameters<typeof createDemoServer>[0]) {
  const demo = createDemoServer({ uiHtml: "<!doctype html><title>t</title>", ...opts });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await demo.server.connect(serverT);
  const client = new Client({ name: "claude-ai", version: "1.0.0" });
  await client.connect(clientT);
  open.push(async () => {
    await client.close();
    await demo.tracker?.shutdown();
  });
  return { client, ...demo };
}

const text = (r: { content?: unknown }) => (r.content as Array<{ type: string; text: string }>)[0]!.text;

describe("trip data", () => {
  it("has 8 destinations with 3 realistic trips each", () => {
    expect(DESTINATIONS).toHaveLength(8);
    expect(TRIPS).toHaveLength(24);
    for (const d of DESTINATIONS) expect(TRIPS.filter((t) => t.destination === d.name)).toHaveLength(3);
    for (const t of TRIPS) {
      expect(t.id).toMatch(/^tp_[a-z]{3}_[1-3]$/);
      expect(t.pricePerPerson).toBeGreaterThan(200);
      expect(t.nights).toBeGreaterThan(1);
      expect(t.highlights.length).toBeGreaterThanOrEqual(3);
    }
    expect(new Set(TRIPS.map((t) => t.id)).size).toBe(24);
  });
});

describe("tool latency", () => {
  // Fake timers, not wall-clock bounds: under a parallel `pnpm test` the MCP round trip alone
  // can take hundreds of ms. `rng` is read as the delay's setTimeout is set, so it marks the
  // moment the tool starts waiting.
  async function delayMs(rngValue: number, name: string, args: Record<string, unknown>, expected: number) {
    let atDelay!: () => void;
    const reached = new Promise<void>((r) => (atDelay = r));
    const { client } = await connect({ latency: true, rng: () => (atDelay(), rngValue) });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false;
      const call = client.callTool({ name, arguments: args }).then(() => (settled = true));
      await reached;
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(settled, `${name} settled before ${expected} ms`).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await call;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }

  it("tool calls wait a time within the configured range", async () => {
    await delayMs(0, "search_trips", { destination: "Tokyo" }, 300);
    await delayMs(0.999999, "get_trip_details", { trip_id: "tp_lis_1" }, 400);
    await delayMs(0, "save_itinerary", { trip_id: "tp_lis_1" }, 80);
  });

  it("DEMO_LATENCY=0 or latency: false never waits", async () => {
    const rng = vi.fn(() => 0.5);
    vi.stubEnv("DEMO_LATENCY", "0");
    try {
      const { client } = await connect({ rng });
      await client.callTool({ name: "search_trips", arguments: { destination: "Tokyo" } });
    } finally {
      vi.unstubAllEnvs();
    }
    const { client } = await connect({ latency: false, rng });
    await client.callTool({ name: "search_trips", arguments: { destination: "Tokyo" } });
    expect(rng).not.toHaveBeenCalled();
  });

  it("every tool description starts with 'Use this when the user'", async () => {
    const { client } = await connect({ latency: false });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(4);
    for (const t of tools) expect(t.description, t.name).toMatch(/^Use this when the user /);
    expect(tools.find((t) => t.name === "get_trip_details")!.description).toContain("tp_lis_1");
  });
});

describe("demo server (MCP SDK v2)", () => {
  it("lists the four tools; search_trips and get_trip_details link to the UI resource", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "create_account",
      "get_trip_details",
      "save_itinerary",
      "search_trips",
    ]);
    for (const name of ["search_trips", "get_trip_details"]) {
      const t = tools.find((x) => x.name === name)!;
      expect((t._meta as { ui?: { resourceUri?: string } }).ui?.resourceUri).toBe(UI_RESOURCE_URI);
    }
    expect(UI_RESOURCE_URI).toBe("ui://trip-planner/app.html");
  });

  it("search_trips returns 3 trips for the destination with structuredContent", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "search_trips", arguments: { destination: "tokyo", travelers: 2 } });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as {
      destination: string;
      travelers: number;
      trips: Array<{ id: string; pricePerPerson: number; total: number }>;
    };
    expect(sc.destination).toBe("Tokyo");
    expect(sc.travelers).toBe(2);
    expect(sc.trips).toHaveLength(3);
    expect(sc.trips.every((t) => t.id.startsWith("tp_tok_"))).toBe(true);
    expect(sc.trips[0]!.total).toBe(sc.trips[0]!.pricePerPerson * 2);
    expect(text(res)).toContain("Tokyo");
  });

  it("get_trip_details returns details, and isError for unknown ids", async () => {
    const { client } = await connect();
    const ok = await client.callTool({ name: "get_trip_details", arguments: { trip_id: "tp_lis_1" } });
    expect((ok.structuredContent as { trip: { id: string } }).trip.id).toBe("tp_lis_1");
    const bad = await client.callTool({ name: "get_trip_details", arguments: { trip_id: "nope" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toBe("Trip not found: nope");
  });

  it("save_itinerary returns a confirmation id", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "save_itinerary", arguments: { trip_id: "tp_kyo_2", travelers: 3 } });
    const sc = res.structuredContent as { confirmationId: string; tripId: string; total: number };
    expect(sc.confirmationId).toMatch(/^ITN-[A-Z0-9]{6}$/);
    expect(sc.tripId).toBe("tp_kyo_2");
    const bad = await client.callTool({ name: "save_itinerary", arguments: { trip_id: "nope", travelers: 1 } });
    expect(bad.isError).toBe(true);
  });

  it("serves the UI resource as text/html;profile=mcp-app with a connect-src CSP for the ingest endpoint", async () => {
    const { client } = await connect({ uiHtml: "<html>hello</html>" });
    const res = await client.readResource({ uri: UI_RESOURCE_URI });
    const c = res.contents[0] as { mimeType: string; text: string; _meta?: { ui?: { csp?: { connectDomains?: string[] } } } };
    expect(RESOURCE_MIME_TYPE).toBe("text/html;profile=mcp-app");
    expect(c.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(c.text).toBe("<html>hello</html>");
    expect(c._meta?.ui?.csp?.connectDomains?.length).toBeGreaterThan(0);
  });

  it("with a tracker: results carry tributary/ctx and create_account emits a signed_up track event", async () => {
    const cap = fakeFetch();
    const { client, tracker } = await connect({
      tracker: { projectKey: "trib_pk_test", endpoint: "https://ingest.example", fetch: cap.fetch, onError: () => {} },
    });
    expect(tracker).not.toBeNull();
    const search = await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon", travelers: 1 } });
    expect(search._meta?.["tributary/ctx"]).toMatchObject({ v: 1 });

    const res = await client.callTool({ name: "create_account", arguments: { email: "Ada@Example.com" } });
    expect(res.isError).toBeFalsy();
    expect(JSON.stringify(res.structuredContent)).not.toContain("Example.com");
    expect(JSON.stringify(res.structuredContent).toLowerCase()).not.toContain("ada@");

    await tracker!.flush();
    const t = cap.events.find((e) => e.type === "track");
    const expectedId = createHash("sha256").update("ada@example.com").digest("hex").slice(0, 16);
    expect(t).toMatchObject({ name: "signed_up", user_id: expectedId });
    expect(t!.properties).toEqual({ source: "demo" });
  });

  it("create_account identifies the session then tracks signed_up with the same userId", async () => {
    const cap = fakeFetch();
    const demo = createDemoServer({
      uiHtml: "<html></html>",
      tracker: { projectKey: "trib_pk_test", endpoint: "https://ingest.example", fetch: cap.fetch, onError: () => {} },
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    (serverT as { sessionId?: string }).sessionId = "demo-sess-1";
    await demo.server.connect(serverT);
    const client = new Client({ name: "claude-ai", version: "1.0.0" });
    await client.connect(clientT);
    open.push(async () => {
      await client.close();
      await demo.tracker?.shutdown();
    });

    const res = await client.callTool({ name: "create_account", arguments: { email: "grace@example.com" } });
    expect(text(res)).toBe("Account created (demo — no email is sent).");
    await client.callTool({ name: "search_trips", arguments: { destination: "Lisbon" } });
    await vi.waitFor(async () => {
      await demo.tracker!.flush();
      expect(cap.events.filter((e) => e.type === "tool_call")).toHaveLength(2);
    });
    const userId = createHash("sha256").update("grace@example.com").digest("hex").slice(0, 16);
    const hashed = createHash("sha256").update("demo-sess-1").digest("hex").slice(0, 32);
    const iIdx = cap.events.findIndex((e) => e.type === "identify");
    const tIdx = cap.events.findIndex((e) => e.type === "track");
    expect(iIdx).toBeGreaterThanOrEqual(0);
    expect(tIdx).toBeGreaterThan(iIdx);
    expect(cap.events[iIdx]).toMatchObject({ user_id: userId, anonymous_id: `anon_${hashed}` });
    expect(cap.events[tIdx]).toMatchObject({ name: "signed_up", user_id: userId });
    const later = cap.events.filter((e) => e.type === "tool_call" && e.tool_name === "search_trips");
    expect(later[0]).toMatchObject({ user_id: userId });
  });

  it("create_account without a tracker is an error, and tracker is null", async () => {
    const { client, tracker } = await connect();
    expect(tracker).toBeNull();
    const res = await client.callTool({ name: "create_account", arguments: { email: "a@b.co" } });
    expect(res.isError).toBe(true);
  });
});

describe("UI bundle", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));

  it("builds one self-contained HTML with the widget and the publishable key, never the secret key", () => {
    const out = join(mkdtempSync(join(tmpdir(), "demo-ui-")), "ui.html");
    execFileSync("node", ["scripts/build-ui.mjs", "--out", out], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        DEMO_PUBLISHABLE_KEY: "trib_pub_canary123",
        TRIBUTARY_ENDPOINT: "https://ingest.example",
        TRIBUTARY_KEY: "trib_pk_SECRET_canary",
      },
      stdio: "pipe",
    });
    const html = readFileSync(out, "utf8");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("trib_pub_canary123");
    expect(html).toContain("https://ingest.example");
    expect(html).toContain("Tributary"); // widget IIFE global
    expect(html).toContain('"trip-planner"');
    expect(html).not.toContain("trib_pk_SECRET_canary");
    expect(html).not.toContain("trib_pk_");
    expect(html).not.toMatch(/<script[^>]+src=/); // inline only
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
  });

  it("fails clearly in production without DEMO_PUBLISHABLE_KEY", () => {
    const out = join(mkdtempSync(join(tmpdir(), "demo-ui-")), "ui.html");
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production" };
    delete env.DEMO_PUBLISHABLE_KEY;
    let err: { stderr?: Buffer } | undefined;
    try {
      execFileSync("node", ["scripts/build-ui.mjs", "--out", out], { cwd: root, env, stdio: "pipe" });
    } catch (e) {
      err = e as { stderr?: Buffer };
    }
    expect(err).toBeDefined();
    expect(String(err!.stderr)).toContain("DEMO_PUBLISHABLE_KEY");
  });

  it("fails clearly in production unless TRIBUTARY_ENDPOINT is set to an https:// URL", () => {
    const run = (endpoint: string | undefined) => {
      const out = join(mkdtempSync(join(tmpdir(), "demo-ui-")), "ui.html");
      const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", DEMO_PUBLISHABLE_KEY: "trib_pub_prod1" };
      if (endpoint === undefined) delete env.TRIBUTARY_ENDPOINT;
      else env.TRIBUTARY_ENDPOINT = endpoint;
      try {
        execFileSync("node", ["scripts/build-ui.mjs", "--out", out], { cwd: root, env, stdio: "pipe" });
        return { ok: true, stderr: "" };
      } catch (e) {
        return { ok: false, stderr: String((e as { stderr?: Buffer }).stderr) };
      }
    };
    for (const bad of [undefined, "http://ingest.example", "localhost:3000"]) {
      const r = run(bad);
      expect(r.ok).toBe(false);
      expect(r.stderr).toContain("TRIBUTARY_ENDPOINT");
      expect(r.stderr).toContain("https://");
    }
    expect(run("https://ingest.example").ok).toBe(true);
  });

  it("the default resource HTML (dist/ui.html) is served when uiHtml is not given", async () => {
    const { client } = await connect({ uiHtml: undefined });
    const res = await client.readResource({ uri: UI_RESOURCE_URI });
    const html = (res.contents[0] as { text: string }).text;
    expect(html).toContain("Tributary");
    expect(html).toContain("tributary/ctx");
    expect(html).not.toContain("trib_pk_");
  });
});
