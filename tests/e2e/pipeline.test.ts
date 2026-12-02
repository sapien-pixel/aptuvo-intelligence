import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import type { Tracker } from "@tributary/sdk";
import { createDemoServer } from "demo-app";
import { POST } from "@/app/v1/events/route";
import { getDb } from "@/server/db/client";
import { projects } from "@/server/db/schema";
import { createProjectKey } from "@/server/keys";
import { getOverview } from "@/server/analytics/overview";
import { runFunnel } from "@/server/analytics/funnels";
import { listFunnels, seedDefaultFunnel } from "@/server/funnels-store";
import { getSessionTimeline, listSessions } from "@/server/sessions/queries";
import { labelProject } from "@/server/intents/label";
import { SEED_MIN_SESSIONS } from "@/server/intents/constants";
import { createFakeIntentClaude } from "@/server/ai/fake-claude";
import { getIntentStats } from "@/server/analytics/intents";

let projectId: string;
let tracker: Tracker;
let client: Client;

beforeAll(async () => {
  const [p] = await getDb().insert(projects).values({ name: "e2e" }).returning();
  projectId = p.id;
  const projectKey = await createProjectKey(projectId);

  const demo = createDemoServer({
    uiHtml: "<!doctype html><title>e2e</title>",
    tracker: {
      projectKey,
      endpoint: "http://e2e.local",
      injectIntentParam: true,
      onError: (e) => {
        throw e;
    },
    // Route the SDK's HTTP call straight into the Next route handler.
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u !== "http://e2e.local/v1/events") throw new Error(`unexpected fetch ${u}`);
      return POST(new Request(u, init));
    }) as typeof fetch,
    },
  });
  const server = demo.server;
  tracker = demo.tracker!;

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: "openai-mcp", version: "1.0.0" });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client?.close();
  await tracker?.shutdown();
});

describe("pipeline", () => {
  it("tool calls become a session with an ordered timeline", async () => {
    const search = await client.callTool({
      name: "search_trips",
      arguments: { destination: "Lisbon", travelers: 4, intent: "Plan a group weekend in Lisbon" },
    });
    const missing = await client.callTool({ name: "get_trip_details", arguments: { trip_id: "nope" } });
    // Both results (including the isError one) carry the correlation block for the widget.
    for (const r of [search, missing]) {
      expect(r._meta?.["tributary/ctx"]).toMatchObject({ v: 1, client: "chatgpt", uid: null });
    }
    expect(missing.isError).toBe(true);
    await tracker.flush();

    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const inAMinute = new Date(Date.now() + 60_000);
    const [s] = await listSessions({ projectId, from: hourAgo, to: inAMinute, includeSynthetic: true });
    expect(s).toMatchObject({ client: "chatgpt", toolCalls: 2, errors: 1 });

    const t = await getSessionTimeline({ projectId, sessionId: s.sessionId });
    expect(t!.events.filter((e) => e.type === "tool_call").map((e) => e.toolName)).toEqual([
      "search_trips",
      "get_trip_details",
    ]);
    expect(t!.events.find((e) => e.toolName === "search_trips")!.intentHint).toBe(
      "Plan a group weekend in Lisbon",
    );
  });
});

/** A fresh project and demo server, connected over a transport that has an MCP session id. */
async function connectDemo(existingProjectId?: string) {
  const p = existingProjectId
    ? { id: existingProjectId }
    : (await getDb().insert(projects).values({ name: "e2e-analytics" }).returning())[0]!;
  const projectKey = await createProjectKey(p.id);
  const demo = createDemoServer({
    uiHtml: "<!doctype html><title>e2e</title>",
    tracker: {
      projectKey,
      endpoint: "http://e2e.local",
      onError: (e) => {
        throw e;
      },
      fetch: ((url: string | URL | Request, init?: RequestInit) =>
        POST(new Request(String(url), init))) as typeof fetch,
    },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  (serverSide as { sessionId?: string }).sessionId = `e2e-${crypto.randomUUID()}`;
  await demo.server.connect(serverSide);
  const c = new Client({ name: "claude-ai", version: "1.0.0" });
  await c.connect(clientSide);
  const filters = () => ({
    projectId: p.id,
    from: new Date(Date.now() - 60 * 60_000),
    to: new Date(Date.now() + 60_000),
    client: "all" as const,
    includeSynthetic: true,
  });
  return { projectId: p.id, client: c, tracker: demo.tracker!, filters };
}

describe("analytics path", () => {
  const open: Array<{ client: Client; tracker: Tracker }> = [];
  afterAll(async () => {
    for (const d of open) {
      await d.client.close();
      await d.tracker.shutdown();
    }
  });
  const connect = async () => {
    const d = await connectDemo();
    open.push(d);
    return d;
  };

  const journey = async (c: Client) => {
    const search = await c.callTool({
      name: "search_trips",
      arguments: { destination: "Lisbon", travelers: 2 },
    });
    const tripId = (search.structuredContent as { trips: Array<{ id: string }> }).trips[0]!.id;
    await c.callTool({ name: "get_trip_details", arguments: { trip_id: tripId } });
    await c.callTool({ name: "save_itinerary", arguments: { trip_id: tripId } });
    await c.callTool({ name: "create_account", arguments: { email: "e2e@example.com" } });
  };

  it("demo app → SDK → ingest → Overview reports the sessions and top tools just generated", async () => {
    const d = await connect();
    await journey(d.client);
    await d.tracker.flush();
    const o = await getOverview(d.filters());
    expect(o).toMatchObject({ sessions: 1, users: 1, errorRate: 0, failureRate: 0 });
    expect(o.byClient.find((b) => b.client === "claude")!.sessions).toBe(1);
    expect(o.topTools.map((t) => [t.tool, t.calls]).sort()).toEqual([
      ["create_account", 1],
      ["get_trip_details", 1],
      ["save_itinerary", 1],
      ["search_trips", 1],
    ]);
  });

  it("default funnel on that data counts search → details → save → sign up", async () => {
    const d = await connect();
    await journey(d.client);
    await d.tracker.flush();
    await seedDefaultFunnel(d.projectId);
    const [def] = await listFunnels(d.projectId);
    const r = await runFunnel(d.filters(), def!);
    expect(r.steps.map((s) => s.count)).toEqual([1, 1, 1, 1]);
    expect(r.steps[3]!.fromFirst).toBe(1);
  });

  it("calling get_trip_details('T-4471') first is flagged and shows in failureRate", async () => {
    const d = await connect();
    const r = await d.client.callTool({ name: "get_trip_details", arguments: { trip_id: "T-4471" } });
    expect(r.isError).toBe(true);
    await d.tracker.flush();
    const o = await getOverview(d.filters());
    expect(o.sessions).toBe(1);
    expect(o.failureRate).toBe(1);
    expect(o.topTools.find((t) => t.tool === "get_trip_details")!.flaggedRate).toBe(1);
  });

  it("labels a demo session with fake Claude and shows its intent on the timeline", async () => {
    const first = await connect();
    const sessions = [first];
    for (let i = 1; i < SEED_MIN_SESSIONS; i++) {
      const d = await connectDemo(first.projectId);
      open.push(d);
      sessions.push(d);
    }
    for (const d of sessions) {
      await d.client.callTool({ name: "search_trips", arguments: { destination: "Lisbon", travelers: 2 } });
      await d.tracker.flush();
    }

    // Sessions count as ended once 30 minutes have passed, so label as of two hours from now.
    const now = new Date(Date.now() + 2 * 60 * 60_000);
    const claude = createFakeIntentClaude();
    const r = await labelProject({ claude, now }, first.projectId, { maxBatches: 5, ignoreBudget: true });
    expect(r).toMatchObject({ seeded: true, stoppedBy: "done" });
    expect(r.labelled).toBeGreaterThanOrEqual(SEED_MIN_SESSIONS);

    const f = first.filters();
    const [s] = await listSessions({ ...f, includeSynthetic: true });
    const t = await getSessionTimeline({ projectId: first.projectId, sessionId: s!.sessionId });
    expect(t!.intentId).toBeTruthy();

    const stats = await getIntentStats({ ...f, to: new Date(now.getTime() + 60_000) }, null);
    expect(stats.map((x) => x.intentId)).toContain(t!.intentId);
  });
});
