import { randomUUID } from "node:crypto";
import { Client, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { BRAND, CORRELATION_META_KEY, TributaryCtxSchema, type TributaryCtx, type TributaryEvent } from "@tributary/schema";
import { buildWidgetEvent, createSender } from "@tributary/widget/internal";
import { createDemoServer } from "demo-app";
import type Anthropic from "@anthropic-ai/sdk";
import { mcpToolsToClaude, runAgentLoop, type AgentStop, type ClaudeLike, type ToolOutcome } from "./agent.js";
import { MAX_TOOL_CALLS_PER_SESSION } from "./config.js";
import { emailForHandle, type Rng, type SessionPlan } from "./personas.js";

export const CLIENT_NAMES = { chatgpt: "openai-mcp", claude: "claude-ai" } as const;
export const WIDGET_ID = "trip-planner";
export const UI_CHANCE = 0.7;
export const SIGNUP_CHANCE = 0.06;

/** Tools Claude may call. `create_account` is driven by the simulator so the sign-up rate stays controlled. */
const CLAUDE_TOOLS = new Set(["search_trips", "get_trip_details", "save_itinerary"]);

export type RunSessionOptions = {
  plan: SessionPlan;
  model: string;
  endpoint: string;
  key: string;
  claude: ClaudeLike;
  rng: Rng;
  /**
   * Used for every event request (tracker and widget sender). Ignored in dry runs. Concurrent
   * sessions must pass the same one: trackers with the same endpoint and key share one event queue,
   * which posts with the first tracker's `fetch`.
   */
  fetch?: typeof globalThis.fetch;
  /** Tokens this session may still spend; defaults to unlimited. */
  tokenBudget?: number;
  /** A run-wide budget shared by concurrent sessions; ends this session once it is used up. */
  budgetExhausted?: () => boolean;
  /** Added to every outgoing event's timestamp (backfill: a negative offset into the past). */
  clockOffsetMs?: number;
  /** No network: events are counted, not sent. */
  dryRun?: boolean;
  /**
   * Receives event-delivery errors. Pass one handler for every concurrent session of a run: the
   * shared event queue reports its errors to the first tracker's handler, even after that session
   * has ended. Without it, errors are logged with the session.
   */
  onIngestError?: (message: string) => void;
  log?: (line: string) => void;
};

/** Tool calls the SDK flagged while the session ran. */
export type SessionFlags = { unknownTool: number; fabricatedId: number };

/** The event with its timestamp moved by `offsetMs` (unchanged for 0). */
export function shiftTimestamp(e: TributaryEvent, offsetMs: number): TributaryEvent {
  if (!offsetMs) return e;
  return { ...e, timestamp: new Date(Date.parse(e.timestamp) + offsetMs).toISOString() };
}

/**
 * The session's single `redact` hook: it sees every tracker event before it is sent. It shifts
 * the timestamp by `clockOffsetMs` (backfill) and reports the event to `onEvent` (the session's
 * event and failure-flag counts). Any later per-event transform belongs here too.
 */
export function makeRedact(o: { onEvent: (e: TributaryEvent) => void; clockOffsetMs?: number }): (e: TributaryEvent) => TributaryEvent {
  return (e) => {
    const out = shiftTimestamp(e, o.clockOffsetMs ?? 0);
    o.onEvent(out);
    return out;
  };
}

/** Errors the MCP server returns for a call it rejects (e.g. an unknown tool): a host shows them to the model. */
function isRejectedCall(err: unknown): boolean {
  return err instanceof ProtocolError && (err.code === ProtocolErrorCode.InvalidParams || err.code === ProtocolErrorCode.MethodNotFound);
}

export type SessionResult = {
  plan: SessionPlan;
  ok: boolean;
  stop: AgentStop;
  toolCalls: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  uiActions: string[];
  signedUp: boolean;
  flags: SessionFlags;
  /**
   * Events this session handed to the tracker's queue or the widget sender (in a dry run, that
   * would have been posted). All of them are flushed before the session returns.
   */
  events: number;
  error?: string;
};

const FAILED_STOPS: ReadonlySet<AgentStop> = new Set(["rate_limited", "api_error", "error", "refusal"]);

function resultText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { type?: string; text?: unknown }) => (c?.type === "text" && typeof c.text === "string" ? c.text : JSON.stringify(c)))
    .join("\n");
}

function readCtx(meta: unknown): TributaryCtx | null {
  if (typeof meta !== "object" || meta === null) return null;
  const parsed = TributaryCtxSchema.safeParse((meta as Record<string, unknown>)[CORRELATION_META_KEY]);
  return parsed.success ? parsed.data : null;
}

/** Claude plays the travel assistant; the persona is the user, whose request is the first user message. */
export function systemPrompt(plan: SessionPlan): string {
  const p = plan.persona;
  const party = p.partySize === 1 ? "travelling alone" : `travelling as a party of ${p.partySize}`;
  return [
    `You are a travel assistant with trip-planning tools, chatting with the user ${p.name} (from ${p.homeCity}; ${p.style}; ${party}; ${p.budget} budget).`,
    `Their goal is to ${plan.goal.label.toLowerCase()}, and they have ${p.destination} in mind.`,
    `Use the tools to help them, and fill each tool's optional intent field with one short sentence describing what ${p.name} is trying to accomplish.`,
    `When you are done, finish with a short reply to ${p.name}.`,
  ].join(" ");
}

const UI_HTML = "<!doctype html><title>Trip Planner</title>";

/**
 * The tools Claude is offered, as a tracked server lists them (with the injected `intent`
 * property). They come from a throwaway server whose tracker sends nothing, so the session's own
 * server only connects once Claude has answered: a session whose first Claude call fails sends no
 * events at all.
 */
async function claudeTools(): Promise<Anthropic.Tool[]> {
  const { server, tracker } = createDemoServer({
    latency: false,
    uiHtml: UI_HTML,
    tracker: {
      // Its own key and endpoint: trackers with the same pair share one event queue.
      projectKey: `${BRAND.keyPrefix}tool_probe`,
      endpoint: "http://tool-probe.invalid",
      synthetic: true,
      injectIntentParam: true,
      fetch: (async () => new Response(JSON.stringify({ accepted: 0 }), { status: 200 })) as typeof globalThis.fetch,
    },
  });
  const client = new Client({ name: "traffic-sim-probe", version: "1.0.0" });
  try {
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    await client.connect(clientT);
    const { tools } = await client.listTools();
    return mcpToolsToClaude(tools.filter((t) => CLAUDE_TOOLS.has(t.name)));
  } finally {
    await client.close().catch(() => {});
    await tracker?.shutdown();
  }
}

export async function runSession(o: RunSessionOptions): Promise<SessionResult> {
  const log = o.log ?? (() => {});
  const { plan } = o;
  let events = 0;
  const batchSize = (init?: RequestInit) => {
    try {
      return (JSON.parse(String(init?.body)) as { events?: unknown[] }).events?.length ?? 0;
    } catch {
      return 0; // not an event batch
    }
  };
  // Holds no session state: trackers with the same endpoint and key share one event queue that
  // posts with the FIRST tracker's fetch, so with concurrent sessions this one carries other
  // sessions' events too (and keeps running after this session ends). Server events are therefore
  // counted in the tracker's per-session `redact` hook below, not here.
  const eventFetch = (
    o.dryRun
      ? async (_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
          new Response(JSON.stringify({ accepted: batchSize(init) }), { status: 200 })
      : (o.fetch ?? globalThis.fetch)
  ) as typeof globalThis.fetch;
  // The widget sender is this session's own, so its posts can be counted at the fetch.
  const widgetFetch = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    events += batchSize(init);
    return eventFetch(url, init);
  }) as typeof globalThis.fetch;

  const errors: string[] = [];
  const onIngestError = o.onIngestError ?? ((m: string) => errors.push(m));
  const flags: SessionFlags = { unknownTool: 0, fabricatedId: 0 };
  const userId = plan.userId;
  const clockOffsetMs = o.clockOffsetMs ?? 0;
  const { server, tracker } = createDemoServer({
    rng: o.rng,
    uiHtml: UI_HTML,
    tracker: {
      projectKey: o.key,
      endpoint: o.endpoint,
      synthetic: true,
      injectIntentParam: true,
      fetch: eventFetch,
      // `redact` is per tracker (unlike the queue's fetch/onError), so it both shifts this
      // session's timestamps and counts this session's server events.
      redact: makeRedact({
        clockOffsetMs,
        onEvent: (e) => {
          events++;
          if (e.type !== "tool_call") return;
          if (e.unknown_tool) flags.unknownTool++;
          if (e.suspect_fabricated_id) flags.fabricatedId++;
        },
      }),
      onError: (err) => onIngestError(err instanceof Error ? err.message : String(err)),
      ...(userId ? { identify: () => ({ userId }) } : {}),
    },
  });
  const sender = createSender({ key: o.key, endpoint: o.endpoint, synthetic: true, fetch: widgetFetch });
  const client = new Client({ name: CLIENT_NAMES[plan.client], version: "1.0.0" });

  const result: SessionResult = {
    plan,
    ok: false,
    stop: "error",
    toolCalls: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    uiActions: [],
    signedUp: false,
    flags,
    events: 0,
  };
  let lastCtx: TributaryCtx | null = null;
  const succeeded = new Set<string>();

  const callTool = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    let res;
    try {
      res = await client.callTool({ name, arguments: args });
    } catch (err) {
      // A name the server doesn't know comes back as a protocol error; tell Claude, as a host would.
      // Anything else (transport failure, timeout) ends the session with stop "error".
      if (isRejectedCall(err)) return { text: (err as Error).message, isError: true };
      throw err;
    }
    lastCtx = readCtx(res._meta) ?? lastCtx;
    const isError = res.isError === true;
    if (!isError) succeeded.add(name);
    return { text: resultText(res.content), isError };
  };

  // The session connects to the tracked server (session_start, identify) only after Claude's
  // first reply, so a rate-limited or failed first call leaves no empty session behind.
  let connected = false;
  const connect = async () => {
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    // A session id, like a stateful Streamable HTTP host would have, so events join one session.
    serverT.sessionId = `sim-${randomUUID()}`;
    await server.connect(serverT);
    await client.connect(clientT);
    // Listing tools lets the tracker strip the injected intent from later calls.
    await client.listTools();
  };
  const claude: ClaudeLike = {
    messages: {
      async create(params) {
        const m = await o.claude.messages.create(params);
        if (!connected) {
          connected = true;
          await connect();
        }
        return m;
      },
    },
  };

  try {
    const loop = await runAgentLoop({
      claude,
      model: o.model,
      system: systemPrompt(plan),
      userMessage: plan.goal.request(plan.persona),
      tools: await claudeTools(),
      // Claude is only offered CLAUDE_TOOLS. A name it invents goes to the server, which answers
      // (and the SDK flags) it as unknown; `create_account` stays simulator-driven.
      callTool: (name, args) =>
        name === "create_account" ? Promise.resolve({ text: `Unknown tool: ${name}`, isError: true }) : callTool(name, args),
      maxToolCalls: MAX_TOOL_CALLS_PER_SESSION,
      tokenBudget: o.tokenBudget ?? Number.POSITIVE_INFINITY,
      budgetExhausted: o.budgetExhausted,
    });
    Object.assign(result, {
      stop: loop.stop,
      toolCalls: loop.toolCalls,
      inputTokens: loop.inputTokens,
      outputTokens: loop.outputTokens,
      tokens: loop.inputTokens + loop.outputTokens,
      ok: !FAILED_STOPS.has(loop.stop),
      ...(loop.error ? { error: loop.error } : {}),
    });

    // Simulated widget interaction, tied to the session by the last tool result's correlation block.
    const saved = succeeded.has("save_itinerary");
    const widgetEvent = (ctx: TributaryCtx, kind: "widget_view" | "widget_action", action: string | null) =>
      shiftTimestamp(buildWidgetEvent(ctx, kind, WIDGET_ID, action, {}, true), clockOffsetMs);
    const sendAction = (ctx: TributaryCtx, action: string) => {
      sender.send([widgetEvent(ctx, "widget_action", action)]);
      result.uiActions.push(action);
    };
    if (succeeded.has("get_trip_details") && o.rng() < UI_CHANCE && lastCtx) {
      const ctx: TributaryCtx = lastCtx;
      sender.send([widgetEvent(ctx, "widget_view", null)]);
      sendAction(ctx, "trip_opened");
      if (saved) sendAction(ctx, "save_clicked");
    }
    if (plan.handle && saved && o.rng() < SIGNUP_CHANCE && lastCtx) {
      sendAction(lastCtx, "signup_clicked");
      const signup = await callTool("create_account", { email: emailForHandle(plan.handle) });
      result.signedUp = !signup.isError;
    }
  } catch (err) {
    result.ok = false;
    result.stop = "error";
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    await tracker?.flush();
    await sender.flush();
    await client.close().catch(() => {});
    await tracker?.shutdown();
    result.events = events;
  }
  if (errors.length) log(`  ingest errors: ${[...new Set(errors)].join("; ")}`);
  return result;
}
