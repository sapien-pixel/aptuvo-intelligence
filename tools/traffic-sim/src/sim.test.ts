import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/client";
import type { ClaudeLike } from "./agent.js";
import { createFakeClaude } from "./fake-claude.js";
import { GOALS, PERSONAS, RECURRING_USER_IDS, userIdForHandle, type SessionPlan } from "./personas.js";
import { runSession, systemPrompt } from "./run-session.js";
import { createClaudeClient, main, runSimulation } from "./cli.js";
import { estimateCost, resolveModel, DEFAULT_SIM_MODEL } from "./config.js";
import { fakeFetch, type Sent } from "./test-helpers.js";

const plan = (over: Partial<SessionPlan> = {}): SessionPlan => ({
  persona: PERSONAS[0]!,
  goal: GOALS[0]!,
  client: "claude",
  handle: "sim_test_1",
  userId: userIdForHandle("sim_test_1"),
  returning: false,
  ...over,
});

const base = { model: DEFAULT_SIM_MODEL, endpoint: "http://tributary.test", key: "trib_pk_test" };
const quiet = () => {};
const noSleep = async () => {};
const rateLimit = () => new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());
const failingClaude = (): ClaudeLike => ({ messages: { create: async () => { throw rateLimit(); } } });

describe("config", () => {
  it("resolves the model: --model, then SIM_MODEL, then the default", () => {
    expect(DEFAULT_SIM_MODEL).toBe("claude-haiku-5-5");
    expect(resolveModel(undefined, {})).toBe("claude-haiku-5-5");
    expect(resolveModel(undefined, { SIM_MODEL: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
    expect(resolveModel("claude-opus-5-5", { SIM_MODEL: "claude-sonnet-5-5" })).toBe("claude-opus-5-5");
  });
  it("estimates cost from the price table", () => {
    expect(estimateCost("claude-haiku-5-5", 1_000_000, 1_000_000)).toBeCloseTo(0.6);
    expect(estimateCost("claude-sonnet-5-5", 1_000_000, 0)).toBeCloseTo(2);
    expect(estimateCost("claude-opus-5-5", 0, 1_000_000)).toBeCloseTo(20);
    expect(estimateCost("unknown-model", 1, 1)).toBeNull();
  });
});

describe("systemPrompt", () => {
  it("casts Claude as the travel assistant helping the persona, described in the third person", () => {
    for (const persona of PERSONAS) {
      const p = plan({ persona, goal: GOALS[3]! });
      const s = systemPrompt(p);
      expect(s.startsWith(`You are ${persona.name}`)).toBe(false);
      expect(s).toMatch(/^You are a travel assistant/);
      expect(s).toContain(persona.name);
      expect(s).toContain(persona.homeCity);
      expect(s).toContain(persona.budget);
      expect(s).toContain(GOALS[3]!.label.toLowerCase());
      expect(s).toMatch(/intent/);
      expect(s).not.toMatch(/\byour goal\b/i);
      const sentences = s.split(/(?<=\.)\s+/).filter(Boolean);
      expect(sentences.length).toBeGreaterThanOrEqual(3);
      expect(sentences.length).toBeLessThanOrEqual(6);
    }
  });
});

describe("runSession", () => {
  it("produces session_start + tool_calls, all synthetic, with the client name, user and intent", async () => {
    const f = fakeFetch();
    const r = await runSession({ ...base, plan: plan({ client: "chatgpt" }), claude: createFakeClaude(), rng: () => 0.99, fetch: f.fetch, log: quiet });
    expect(r.ok).toBe(true);
    expect(r.toolCalls).toBeGreaterThanOrEqual(2);
    expect(r.tokens).toBeGreaterThan(0);
    const types = f.events.map((e) => e.type);
    expect(types).toContain("session_start");
    expect(types.filter((t) => t === "tool_call").length).toBe(r.toolCalls);
    expect(f.events.every((e) => e.is_synthetic === true)).toBe(true);
    const start = f.events.find((e) => e.type === "session_start")!;
    expect(start.client_name).toBe("openai-mcp");
    expect(start.client).toBe("chatgpt");
    expect(start.user_id).toBe(userIdForHandle("sim_test_1"));
    expect(start.transport_session_id).toBeTruthy();
    const call = f.events.find((e) => e.type === "tool_call")!;
    expect(typeof call.intent_hint).toBe("string");
    expect((call.intent_hint as string).length).toBeGreaterThan(0);
    // rng 0.99: no UI events, no signup
    expect(types).not.toContain("widget_view");
    expect(r.uiActions).toEqual([]);
  });

  it("anonymous sessions carry no user id; claude sessions use claude-ai", async () => {
    const f = fakeFetch();
    await runSession({ ...base, plan: plan({ handle: null, userId: null }), claude: createFakeClaude(), rng: () => 0.99, fetch: f.fetch, log: quiet });
    const start = f.events.find((e) => e.type === "session_start")!;
    expect(start.client_name).toBe("claude-ai");
    expect(start.user_id).toBeNull();
    expect(f.events.some((e) => e.type === "identify")).toBe(false);
  });

  it("sends widget view/actions with the session's correlation context, and signs up identified savers", async () => {
    const f = fakeFetch();
    const r = await runSession({ ...base, plan: plan(), claude: createFakeClaude(), rng: () => 0, fetch: f.fetch, log: quiet });
    expect(r.uiActions).toEqual(["trip_opened", "save_clicked", "signup_clicked"]);
    expect(r.signedUp).toBe(true);
    const start = f.events.find((e) => e.type === "session_start")!;
    const widget = f.events.filter((e) => e.type === "widget_view" || e.type === "widget_action");
    expect(widget.map((e) => e.action ?? null)).toEqual([null, "trip_opened", "save_clicked", "signup_clicked"]);
    for (const w of widget) {
      expect(w.is_synthetic).toBe(true);
      expect(w.widget_id).toBe("trip-planner");
      expect(w.transport_session_id).toBe(start.transport_session_id);
      expect(w.user_id).toBe(start.user_id);
      expect(w.client).toBe("claude");
    }
    const signup = f.events.find((e) => e.type === "tool_call" && e.tool_name === "create_account");
    expect(signup).toBeTruthy();
    const conversion = f.events.find((e) => e.type === "track" && e.name === "signed_up")!;
    expect(conversion.user_id).toBe(start.user_id); // conversion joins the session's user
    expect(conversion.is_synthetic).toBe(true);
  });

  it("anonymous users never sign up", async () => {
    const f = fakeFetch();
    const r = await runSession({ ...base, plan: plan({ handle: null, userId: null }), claude: createFakeClaude(), rng: () => 0, fetch: f.fetch, log: quiet });
    expect(r.signedUp).toBe(false);
    expect(f.events.some((e) => e.tool_name === "create_account")).toBe(false);
  });

  it("a 429 on the first Claude call ends the session without sending any events", async () => {
    const f = fakeFetch();
    const claude: ClaudeLike = { messages: { create: vi.fn(async () => { throw rateLimit(); }) } };
    const r = await runSession({ ...base, plan: plan(), claude, rng: () => 0, fetch: f.fetch, log: quiet });
    expect(r.ok).toBe(false);
    expect(r.stop).toBe("rate_limited");
    expect(r.events).toBe(0);
    expect(f.spy).not.toHaveBeenCalled();
  });

  it("a 429 after the first Claude call ends the session cleanly with its events flushed", async () => {
    const f = fakeFetch();
    const inner = createFakeClaude();
    let n = 0;
    const claude: ClaudeLike = {
      messages: {
        create: async (p) => {
          if (++n === 2) throw rateLimit();
          return inner.messages.create(p);
        },
      },
    };
    const r = await runSession({ ...base, plan: plan(), claude, rng: () => 0, fetch: f.fetch, log: quiet });
    expect(r.ok).toBe(false);
    expect(r.stop).toBe("rate_limited");
    expect(r.toolCalls).toBe(1);
    const types = f.events.map((e) => e.type);
    expect(types).toContain("session_start");
    expect(types).toContain("identify");
    expect(types.filter((t) => t === "tool_call")).toHaveLength(1);
  });
});

describe("runSimulation", () => {
  it("client mix is within 10 points over 200 sessions and returning users never repeat", async () => {
    const f = fakeFetch();
    const s = await runSimulation({ ...base, sessions: 200, maxTokens: 1e12, seed: 11, claude: createFakeClaude(), fetch: f.fetch, dryRun: false, log: quiet });
    expect(s.sessionsRun).toBe(200);
    const starts = f.events.filter((e) => e.type === "session_start");
    expect(starts).toHaveLength(200);
    const chatgpt = starts.filter((e) => e.client_name === "openai-mcp").length;
    expect(Math.abs(chatgpt / 2 - 60)).toBeLessThanOrEqual(10);
    const identified = starts.filter((e) => e.user_id !== null);
    expect(Math.abs(identified.length / 2 - 70)).toBeLessThanOrEqual(10);
    const recurring = new Set(RECURRING_USER_IDS);
    // Returning users are drawn without replacement per run: each of the 25 appears at most once,
    // and once the pool is used up identified sessions are new users.
    const returning = identified.filter((e) => recurring.has(e.user_id as string)).map((e) => e.user_id);
    expect(new Set(returning).size).toBe(returning.length);
    expect(returning.length).toBe(RECURRING_USER_IDS.length);
    expect(f.events.every((e) => e.is_synthetic === true)).toBe(true);
  }, 120_000);

  it("a 429 in one session does not stop the run", async () => {
    const f = fakeFetch();
    const inner = createFakeClaude();
    let n = 0;
    const claude: ClaudeLike = {
      messages: {
        create: async (p) => {
          n++;
          if (n === 1) throw new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());
          return inner.messages.create(p);
        },
      },
    };
    const s = await runSimulation({ ...base, sessions: 3, maxTokens: 1e9, seed: 1, claude, fetch: f.fetch, dryRun: false, log: quiet, sleep: noSleep });
    expect(s.sessionsRun).toBe(3);
    expect(s.completed).toBe(2);
    expect(s.results[0]!.stop).toBe("rate_limited");
  });

  it("stops at --max-tokens", async () => {
    const f = fakeFetch();
    const s = await runSimulation({ ...base, sessions: 15, maxTokens: 5000, seed: 3, claude: createFakeClaude(), fetch: f.fetch, dryRun: false, log: quiet });
    expect(s.sessionsRun).toBeLessThan(15);
    expect(s.inputTokens + s.outputTokens).toBeGreaterThanOrEqual(5000);
    // overshoot is bounded by a single Claude turn
    expect(s.inputTokens + s.outputTokens).toBeLessThan(5000 + 3000);
  });

  it("is deterministic for a seed", async () => {
    const a = await runSimulation({ ...base, sessions: 5, maxTokens: 1e9, seed: 99, claude: createFakeClaude(), fetch: fakeFetch().fetch, dryRun: false, log: quiet });
    const b = await runSimulation({ ...base, sessions: 5, maxTokens: 1e9, seed: 99, claude: createFakeClaude(), fetch: fakeFetch().fetch, dryRun: false, log: quiet });
    const pick = (s: typeof a) => s.results.map((r) => [r.plan.persona.name, r.plan.goal.label, r.plan.client, r.plan.userId, r.uiActions]);
    expect(pick(a)).toEqual(pick(b));
  });
});

describe("main (CLI)", () => {
  it("--dry-run needs no env, sends nothing and exits 0", async () => {
    const f = fakeFetch();
    const out: string[] = [];
    const code = await main(["--dry-run", "--sessions", "3", "--seed", "5"], {}, { fetch: f.fetch, log: (l) => out.push(l) });
    expect(code).toBe(0);
    expect(f.spy).not.toHaveBeenCalled();
    expect(out.join("\n")).toMatch(/dry run/i);
    expect(out.join("\n")).toMatch(/sessions: 3/);
  });

  it("missing env vars outside dry-run: clear message, exit 1", async () => {
    const out: string[] = [];
    const code = await main([], {}, { log: (l) => out.push(l) });
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).toContain("ANTHROPIC_API_KEY");
    expect(text).toContain("SIM_TRIBUTARY_KEY");
    expect(text).toContain("TRIBUTARY_ENDPOINT");
  });

  it("SIM_FAKE_CLAUDE=1 needs no API key and sends events through fetch", async () => {
    const f = fakeFetch();
    const code = await main(["--sessions", "2", "--seed", "4"], { SIM_FAKE_CLAUDE: "1", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" }, { fetch: f.fetch, log: quiet });
    expect(code).toBe(0);
    expect(f.events.filter((e) => e.type === "session_start")).toHaveLength(2);
    expect(f.urls.every((u) => u === "http://t.test/v1/events")).toBe(true);
  });

  it("exits 1 when no session completed", async () => {
    const claude: ClaudeLike = {
      messages: {
        create: async () => {
          throw new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());
        },
      },
    };
    const code = await main(["--sessions", "2"], { ANTHROPIC_API_KEY: "k", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" }, { fetch: fakeFetch().fetch, claude, log: quiet, sleep: noSleep });
    expect(code).toBe(1);
  });

  it("builds the real client from the injected env key, with a timeout and retries", async () => {
    const c = createClaudeClient({ ANTHROPIC_API_KEY: "sk-ant-injected" }) as unknown as Anthropic;
    expect(c).toBeInstanceOf(Anthropic);
    expect(c.apiKey).toBe("sk-ant-injected");
    expect(c.timeout).toBe(60_000);
    expect(c.maxRetries).toBe(2);

    const createClaude = vi.fn((_env: Record<string, string | undefined>) => createFakeClaude());
    const env = { ANTHROPIC_API_KEY: "sk-ant-from-main", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" };
    const code = await main(["--sessions", "1", "--seed", "2"], env, { fetch: fakeFetch().fetch, createClaude, log: quiet });
    expect(code).toBe(0);
    expect(createClaude).toHaveBeenCalledTimes(1);
    expect(createClaude.mock.calls[0]![0].ANTHROPIC_API_KEY).toBe("sk-ant-from-main");
  });

  it("rejects a key that is not a secret project key", async () => {
    const out: string[] = [];
    const code = await main(["--sessions", "1"], { SIM_FAKE_CLAUDE: "1", SIM_TRIBUTARY_KEY: "trib_pub_x", TRIBUTARY_ENDPOINT: "http://t.test" }, { fetch: fakeFetch().fetch, log: (l) => out.push(l) });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("trib_pk_");
  });
});

describe("failure flags", () => {
  /** Fake Claude that calls get_trip_details with an id nobody gave it, plus a tool the server lacks. */
  const misfiringClaude = (): ClaudeLike => {
    let turn = 0;
    const usage = { input_tokens: 100, output_tokens: 10 };
    const msg = (stop: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "fake", content, stop_reason: stop, stop_sequence: null, usage }) as never;
    return {
      messages: {
        async create() {
          turn++;
          if (turn === 1) return msg("tool_use", [{ type: "tool_use", id: "t1", name: "get_trip_details", input: { trip_id: "T-4471" } }]);
          if (turn === 2) return msg("tool_use", [{ type: "tool_use", id: "t2", name: "book_hotel", input: { hotel: "x" } }]);
          return msg("end_turn", [{ type: "text", text: "Sorry." }]);
        },
      },
    };
  };

  it("summary counts sessions with unknown-tool and made-up-ID flags (fake Claude calling get_trip_details('T-4471'))", async () => {
    const f = fakeFetch();
    const r = await runSession({ ...base, plan: plan(), claude: misfiringClaude(), rng: () => 0.99, fetch: f.fetch, log: quiet });
    expect(r.flags).toEqual({ unknownTool: 1, fabricatedId: 1 });
    // The unknown tool's protocol error goes back to Claude as a tool error; the session still completes.
    expect(r.ok).toBe(true);
    expect(r.stop).toBe("end_turn");
    expect(f.events.every((e) => e.is_synthetic === true)).toBe(true);

    const out: string[] = [];
    const s = await runSimulation({ ...base, sessions: 2, maxTokens: 1_000_000, seed: 1, claude: misfiringClaude(), fetch: f.fetch, dryRun: false, log: (l) => out.push(l) });
    // The scripted Claude only misfires in its first session.
    expect(s.flags).toEqual({ unknownTool: 1, fabricatedId: 1, sessionsWithUnknownTool: 1, sessionsWithFabricatedId: 1 });
    const { main: runMain } = await import("./cli.js");
    const lines: string[] = [];
    await runMain(["--sessions", "1", "--seed", "1"], { SIM_FAKE_CLAUDE: "1", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" }, { fetch: f.fetch, claude: misfiringClaude(), log: (l) => lines.push(l) });
    expect(lines.join("\n")).toMatch(/unknown tool: 1 calls in 1 sessions \(100%\)/i);
    expect(lines.join("\n")).toMatch(/made-up ID: 1 calls in 1 sessions \(100%\)/i);
  });

  it("a normal session has no flags", async () => {
    const r = await runSession({ ...base, plan: plan(), claude: createFakeClaude(), rng: () => 0.99, fetch: fakeFetch().fetch, log: quiet });
    expect(r.flags).toEqual({ unknownTool: 0, fabricatedId: 0 });
  });
});

describe("clock offset", () => {
  it("clockOffsetMs shifts tool_call, identify, track and widget timestamps by the offset", async () => {
    const offset = -10 * 24 * 3_600_000;
    const f = fakeFetch();
    const before = Date.now();
    const r = await runSession({ ...base, plan: plan(), claude: createFakeClaude(), rng: () => 0, fetch: f.fetch, log: quiet, clockOffsetMs: offset });
    const after = Date.now();
    expect(r.signedUp).toBe(true);
    const types = new Set(f.events.map((e) => e.type));
    for (const t of ["session_start", "tool_call", "identify", "track", "widget_view", "widget_action"]) expect(types).toContain(t);
    for (const e of f.events) {
      const t = Date.parse(e.timestamp as string);
      expect(t).toBeGreaterThanOrEqual(before + offset);
      expect(t).toBeLessThanOrEqual(after + offset);
    }
  });

  it("without an offset timestamps are the real time", async () => {
    const f = fakeFetch();
    const before = Date.now();
    await runSession({ ...base, plan: plan(), claude: createFakeClaude(), rng: () => 0, fetch: f.fetch, log: quiet });
    for (const e of f.events) expect(Date.parse(e.timestamp as string)).toBeGreaterThanOrEqual(before);
  });
});

describe("tool-call errors", () => {
  it("a transport failure ends the session with stop 'error' instead of going to Claude", async () => {
    const spy = vi.spyOn(Client.prototype, "callTool").mockRejectedValueOnce(new Error("Request timed out"));
    try {
      const f = fakeFetch();
      const r = await runSession({ ...base, plan: plan(), claude: createFakeClaude(), rng: () => 0.99, fetch: f.fetch, log: quiet });
      expect(r.ok).toBe(false);
      expect(r.stop).toBe("error");
      expect(r.error).toContain("Request timed out");
      expect(r.toolCalls).toBe(1);
      expect(r.tokens).toBeGreaterThan(0);
      expect(f.events.some((e) => e.type === "session_start")).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("concurrency and the cost gate", () => {
  /** Fake Claude that is slow enough for sessions to overlap, and counts requests in flight. */
  const slowClaude = () => {
    const inner = createFakeClaude();
    const stats = { inFlight: 0, maxInFlight: 0 };
    const claude: ClaudeLike = {
      messages: {
        async create(p) {
          stats.inFlight++;
          stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
          await new Promise((r) => setTimeout(r, 15));
          stats.inFlight--;
          return inner.messages.create(p);
        },
      },
    };
    return { claude, stats };
  };

  it("concurrency 4 runs sessions in parallel and still honours --max-tokens", async () => {
    const a = slowClaude();
    const s = await runSimulation({ ...base, sessions: 12, maxTokens: 1e9, seed: 8, claude: a.claude, fetch: fakeFetch().fetch, dryRun: false, log: quiet, concurrency: 4 });
    expect(s.sessionsRun).toBe(12);
    expect(s.completed).toBe(12);
    expect(a.stats.maxInFlight).toBe(4);

    const b = slowClaude();
    const capped = await runSimulation({ ...base, sessions: 40, maxTokens: 5000, seed: 8, claude: b.claude, fetch: fakeFetch().fetch, dryRun: false, log: quiet, concurrency: 4 });
    expect(b.stats.maxInFlight).toBe(4);
    expect(capped.sessionsRun).toBeLessThan(40);
    expect(capped.stoppedByBudget).toBe(true);
    const used = capped.inputTokens + capped.outputTokens;
    expect(used).toBeGreaterThanOrEqual(5000);
    // overshoot is bounded by one Claude turn per session in flight
    expect(used).toBeLessThan(5000 + 4 * 3000);
  });

  it("without --yes the CLI prints the estimate and runs nothing", async () => {
    const f = fakeFetch();
    const createClaude = vi.fn((_env: Record<string, string | undefined>) => createFakeClaude());
    const out: string[] = [];
    const env = { ANTHROPIC_API_KEY: "k", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" };
    const code = await main(["--sessions", "30", "--backfill-weeks", "4", "--estimate-from", "5000"], env, { fetch: f.fetch, createClaude, log: (l) => out.push(l) });
    expect(code).toBe(0);
    expect(f.spy).not.toHaveBeenCalled();
    expect(createClaude).not.toHaveBeenCalled();
    const text = out.join("\n");
    expect(text).toContain("150,000 tokens");
    expect(text).toMatch(/\$\d+\.\d+/);
    expect(text).toContain("--yes");
    expect(text).not.toMatch(/Total \|/);

    // Without --estimate-from, 6,000 tokens per session; needs no env at all.
    const out2: string[] = [];
    expect(await main(["--sessions", "30", "--backfill-weeks", "4"], {}, { fetch: f.fetch, log: (l) => out2.push(l) })).toBe(0);
    expect(out2.join("\n")).toContain("180,000 tokens");
    expect(f.spy).not.toHaveBeenCalled();
  });

  it("--backfill-weeks requires --sessions; --concurrency is 1–8", async () => {
    const out: string[] = [];
    expect(await main(["--backfill-weeks", "4", "--dry-run", "--yes"], {}, { log: (l) => out.push(l) })).toBe(1);
    expect(out.join("\n")).toContain("--sessions");
    for (const c of ["0", "9", "x"]) expect(await main(["--dry-run", "--concurrency", c], {}, { log: quiet })).toBe(1);
  });

  it("backfill dry run with --yes runs and prints sessions per week", async () => {
    const f = fakeFetch();
    const out: string[] = [];
    const code = await main(["--sessions", "8", "--backfill-weeks", "4", "--dry-run", "--yes", "--seed", "3"], {}, { fetch: f.fetch, log: (l) => out.push(l) });
    expect(code).toBe(0);
    expect(f.spy).not.toHaveBeenCalled();
    const text = out.join("\n");
    expect(text).toMatch(/sessions: 8/);
    expect(text).toMatch(/Backfill \| 4 weeks/);
  });
});

describe("rate limits, failure stop and deadline", () => {
  const env = { ANTHROPIC_API_KEY: "k", SIM_TRIBUTARY_KEY: "trib_pk_x", TRIBUTARY_ENDPOINT: "http://t.test" };

  /** Fails the first `failures` Claude calls, then plays the scripted Claude. */
  const flakyClaude = (failures: number): ClaudeLike => {
    const inner = createFakeClaude();
    let n = 0;
    return { messages: { create: async (p) => (++n <= failures ? Promise.reject(rateLimit()) : inner.messages.create(p)) } };
  };

  it("backs off after a rate-limited session (15 s doubling to a 5 min cap) and resets after a success", async () => {
    const sleeps: number[] = [];
    const s = await runSimulation({
      ...base, sessions: 10, maxTokens: 1e9, seed: 1, claude: flakyClaude(7), fetch: fakeFetch().fetch, dryRun: false, log: quiet,
      maxConsecutiveFailures: 100, sleep: async (ms) => void sleeps.push(ms),
    });
    expect(s.sessionsRun).toBe(10);
    expect(s.completed).toBe(3);
    expect(sleeps).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  });

  it("stops the run after N consecutive failed sessions and says why", async () => {
    const f = fakeFetch();
    const lines: string[] = [];
    const s = await runSimulation({
      ...base, sessions: 50, maxTokens: 1e9, seed: 1, claude: failingClaude(), fetch: f.fetch, dryRun: false, log: (l) => lines.push(l), sleep: noSleep,
    });
    expect(s.sessionsRun).toBe(5);
    expect(s.stoppedByFailures).toBe(true);
    expect(f.spy).not.toHaveBeenCalled();
    expect(lines.join("\n")).toMatch(/5 sessions in a row failed/);

    const many = await runSimulation({
      ...base, sessions: 50, maxTokens: 1e9, seed: 1, claude: failingClaude(), fetch: f.fetch, dryRun: false, log: quiet, sleep: noSleep, concurrency: 4,
    });
    expect(many.stoppedByFailures).toBe(true);
    expect(many.sessionsRun).toBeLessThan(5 + 4);
  });

  it("--max-consecutive-failures sets N; the summary still prints", async () => {
    const out: string[] = [];
    const code = await main(["--sessions", "20", "--max-consecutive-failures", "2"], env, { fetch: fakeFetch().fetch, claude: failingClaude(), log: (l) => out.push(l), sleep: noSleep });
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).toMatch(/sessions: 2 \(0 completed\)/);
    expect(text).toMatch(/stopped after 2 consecutive failed sessions/);
    for (const v of ["0", "x"]) expect(await main(["--dry-run", "--max-consecutive-failures", v], {}, { log: quiet })).toBe(1);
  });

  it("stops taking sessions at the deadline, lets the running one finish and prints the full summary", async () => {
    let t = 0;
    const inner = createFakeClaude();
    const claude: ClaudeLike = { messages: { create: async (p) => { t += 30_000; return inner.messages.create(p); } } };
    const s = await runSimulation({
      ...base, sessions: 10, maxTokens: 1e9, seed: 1, claude, fetch: fakeFetch().fetch, dryRun: false, log: quiet, deadlineMs: 60_000, now: () => t,
    });
    expect(s.sessionsRun).toBe(1);
    expect(s.completed).toBe(1);
    expect(s.stoppedByDeadline).toBe(true);

    t = 0;
    const out: string[] = [];
    const code = await main(["--sessions", "10", "--backfill-weeks", "4", "--yes", "--deadline-minutes", "1"], env, { fetch: fakeFetch().fetch, claude, log: (l) => out.push(l), now: () => t });
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toMatch(/sessions: 1 \(1 completed\)/);
    expect(text).toMatch(/stopped at --deadline-minutes 1/);
    expect(text).toMatch(/Backfill \| 4 weeks/);
    for (const v of ["0", "x"]) expect(await main(["--dry-run", "--deadline-minutes", v], {}, { log: quiet })).toBe(1);
  });

  it("refuses a backfill whose estimate exceeds --max-tokens, even with --yes", async () => {
    const f = fakeFetch();
    const createClaude = vi.fn((_env: Record<string, string | undefined>) => createFakeClaude());
    const out: string[] = [];
    const code = await main(["--sessions", "100", "--backfill-weeks", "4", "--max-tokens", "100000", "--yes"], env, { fetch: f.fetch, createClaude, log: (l) => out.push(l) });
    expect(code).toBe(1);
    expect(createClaude).not.toHaveBeenCalled();
    expect(f.spy).not.toHaveBeenCalled();
    expect(out.join("\n")).toMatch(/600,000 tokens exceeds --max-tokens 100,000/);
    expect(out.join("\n")).not.toMatch(/Total \|/);
  });

  it("prints the run's UTC start time, which is also the backfill's window end", async () => {
    const start = Date.parse("2026-11-20T09:30:00Z");
    const out: string[] = [];
    const code = await main(["--sessions", "4", "--backfill-weeks", "2", "--dry-run", "--yes", "--seed", "3"], {}, { fetch: fakeFetch().fetch, log: (l) => out.push(l), now: () => start });
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Start | 2026-11-20T09:30:00.000Z (UTC)");
    const ats = [...text.matchAll(/@(\S+)/g)].map((m) => Date.parse(m[1]!));
    expect(ats).toHaveLength(4);
    for (const at of ats) expect(at).toBeLessThan(start);
  });

  it("backfill never shifts events into the future (clock offset clamped to ≤ 0)", async () => {
    const f = fakeFetch();
    await runSimulation({
      ...base, sessions: 3, maxTokens: 1e12, seed: 2, claude: createFakeClaude(), fetch: f.fetch, dryRun: false, log: quiet,
      backfill: { weeks: 1, now: new Date(Date.now() + 30 * 24 * 3_600_000) },
    });
    const after = Date.now();
    expect(f.events.length).toBeGreaterThan(0);
    for (const e of f.events) expect(Date.parse(e.timestamp as string)).toBeLessThanOrEqual(after);
  });
});

describe("backfill with concurrent sessions", () => {
  /** Fake Claude whose replies take a little while, so concurrent sessions' trackers overlap. */
  const overlappingClaude = (): ClaudeLike => {
    const inner = createFakeClaude();
    return { messages: { async create(p) { await new Promise((r) => setTimeout(r, 10)); return inner.messages.create(p); } } };
  };

  for (const concurrency of [1, 4]) {
    it(`concurrency ${concurrency}: every session's events are sent with its own offset and counted to it; totals match what ingest received`, async () => {
      const f = fakeFetch();
      const out: string[] = [];
      const s = await runSimulation({
        ...base, sessions: 12, maxTokens: 1e12, seed: 5, claude: overlappingClaude(), fetch: f.fetch, dryRun: false,
        log: (l) => out.push(l), concurrency, backfill: { weeks: 4 },
      });
      expect(s.completed).toBe(12);

      // Per-session log lines: planned start and the events the session says it sent.
      const lines = out.flatMap((l) => {
        const m = l.match(/^#(\d+) @(\S+) .* \| sent (\d+) events \|/);
        return m ? [{ at: Date.parse(m[2]!), sent: Number(m[3]) }] : [];
      });
      expect(lines).toHaveLength(12);
      const ats = lines.map((l) => l.at).sort((a, b) => a - b);
      for (let k = 1; k < ats.length; k++) expect(ats[k]! - ats[k - 1]!).toBeGreaterThan(10 * 60_000);

      // Attribute each event ingest received to the session whose planned start is nearest its timestamp.
      const received = new Map<number, Sent[]>(lines.map((l) => [l.at, []]));
      for (const e of f.events) {
        const t = Date.parse(e.timestamp as string);
        const at = ats.reduce((best, a) => (Math.abs(a - t) < Math.abs(best - t) ? a : best));
        // Shifted by this session's own offset: within the few seconds the session ran of its planned start.
        expect(Math.abs(t - at)).toBeLessThan(60_000);
        received.get(at)!.push(e);
      }
      for (const l of lines) {
        const evs = received.get(l.at)!;
        expect(evs.filter((e) => e.type === "session_start")).toHaveLength(1);
        expect(evs.filter((e) => e.type === "tool_call").length).toBeGreaterThanOrEqual(2);
        expect(l.sent).toBe(evs.length);
      }
      expect(s.events).toBe(f.events.length);
      expect(s.results.reduce((n, r) => n + r.events, 0)).toBe(f.events.length);
    });
  }

  it("ingest errors from the shared event queue are reported for the run, not lost with the session that created it", async () => {
    const rejecting = (async () => new Response("bad", { status: 400 })) as typeof globalThis.fetch;
    const out: string[] = [];
    await runSimulation({
      ...base, sessions: 8, maxTokens: 1e12, seed: 5, claude: overlappingClaude(), fetch: rejecting, dryRun: false,
      log: (l) => out.push(l), concurrency: 4, backfill: { weeks: 4 },
    });
    expect(out.filter((l) => /^Ingest errors \| .*ingest responded 400/.test(l))).toHaveLength(1);
  });
});
