import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { mcpToolsToClaude, runAgentLoop, type ClaudeLike } from "./agent.js";

const usage = (input: number, output: number) =>
  ({ input_tokens: input, output_tokens: output }) as unknown as Anthropic.Usage;

function msg(stop: Anthropic.StopReason, content: unknown[], input = 100, output = 20): Anthropic.Message {
  return { id: "m", type: "message", role: "assistant", model: "x", content, stop_reason: stop, usage: usage(input, output) } as unknown as Anthropic.Message;
}
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });

function scripted(turns: Array<Anthropic.Message | Error>) {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const create = vi.fn(async (p: Anthropic.MessageCreateParamsNonStreaming) => {
    calls.push(structuredClone(p));
    const t = turns.shift();
    if (!t) throw new Error("script exhausted");
    if (t instanceof Error) throw t;
    return t;
  });
  return { client: { messages: { create } } as unknown as ClaudeLike, calls };
}

const tools = [
  { name: "search_trips", description: "Search", inputSchema: { type: "object", properties: { destination: { type: "string" }, intent: { type: "string" } }, required: ["destination"] } },
];

describe("mcpToolsToClaude", () => {
  it("keeps the MCP input schema, including the injected intent property", () => {
    const out = mcpToolsToClaude(tools);
    expect(out).toEqual([{ name: "search_trips", description: "Search", input_schema: tools[0]!.inputSchema }]);
  });
});

describe("runAgentLoop", () => {
  it("sends the documented request shape and returns all tool results for a turn in one user message", async () => {
    const { client, calls } = scripted([
      msg("tool_use", [toolUse("a", "search_trips", { destination: "Lisbon" }), toolUse("b", "get_trip_details", { trip_id: "nope" })]),
      msg("end_turn", [{ type: "text", text: "Done." }]),
    ]);
    const callTool = vi.fn(async (name: string, args: Record<string, unknown>) =>
      name === "search_trips" ? { text: `found ${String(args.destination)}`, isError: false } : { text: "Trip not found: nope", isError: true },
    );
    const r = await runAgentLoop({ claude: client, model: "claude-haiku-5-5", system: "sys", userMessage: "hi", tools: mcpToolsToClaude(tools), callTool, maxToolCalls: 12, tokenBudget: 1e9 });
    expect(r).toMatchObject({ stop: "end_turn", toolCalls: 2, inputTokens: 200, outputTokens: 40 });
    const p = calls[0]!;
    expect(p).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 2048, system: "sys", tool_choice: { type: "auto" }, output_config: { effort: "low" } });
    expect(p).not.toHaveProperty("thinking");
    expect(p).not.toHaveProperty("temperature");
    expect(p.messages).toEqual([{ role: "user", content: "hi" }]);
    const second = calls[1]!.messages;
    expect(second).toHaveLength(3);
    expect(second[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "a", content: "found Lisbon" },
        { type: "tool_result", tool_use_id: "b", content: "Trip not found: nope", is_error: true },
      ],
    });
  });

  it("stops at the tool-call cap", async () => {
    const turns = Array.from({ length: 10 }, (_, i) => msg("tool_use", [toolUse(`t${i}a`, "search_trips", {}), toolUse(`t${i}b`, "search_trips", {})]));
    const { client } = scripted(turns);
    const callTool = vi.fn(async () => ({ text: "ok", isError: false }));
    const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool, maxToolCalls: 5, tokenBudget: 1e9 });
    expect(r.stop).toBe("tool_cap");
    expect(r.toolCalls).toBe(5);
    expect(callTool).toHaveBeenCalledTimes(5);
  });

  it("does not run tools from a max_tokens or refusal turn", async () => {
    for (const stop of ["max_tokens", "refusal"] as const) {
      const { client } = scripted([msg(stop, [toolUse("a", "search_trips", { destination: "L" })])]);
      const callTool = vi.fn(async () => ({ text: "ok", isError: false }));
      const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool, maxToolCalls: 12, tokenBudget: 1e9 });
      expect(r.stop).toBe(stop);
      expect(callTool).not.toHaveBeenCalled();
    }
  });

  it("ends cleanly on a rate limit or API error", async () => {
    const rl = new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, "slow down", new Headers());
    const { client } = scripted([msg("tool_use", [toolUse("a", "search_trips", {})]), rl]);
    const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool: async () => ({ text: "ok", isError: false }), maxToolCalls: 12, tokenBudget: 1e9 });
    expect(r).toMatchObject({ stop: "rate_limited", toolCalls: 1, inputTokens: 100 });

    const api = new Anthropic.InternalServerError(500, { type: "error", error: { type: "api_error", message: "boom" } }, "boom", new Headers());
    const s2 = scripted([api]);
    const r2 = await runAgentLoop({ claude: s2.client, model: "m", system: "s", userMessage: "u", tools: [], callTool: async () => ({ text: "", isError: false }), maxToolCalls: 12, tokenBudget: 1e9 });
    expect(r2.stop).toBe("api_error");
  });

  it("stops once the token budget is used up", async () => {
    const turns = Array.from({ length: 10 }, (_, i) => msg("tool_use", [toolUse(`t${i}`, "search_trips", {})], 400, 100));
    const { client, calls } = scripted(turns);
    const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool: async () => ({ text: "ok", isError: false }), maxToolCalls: 12, tokenBudget: 1200 });
    expect(r.stop).toBe("budget");
    expect(calls).toHaveLength(3);
  });
  it("stops once a shared budget says it is exhausted", async () => {
    const turns = Array.from({ length: 10 }, (_, i) => msg("tool_use", [toolUse(`t${i}`, "search_trips", {})], 400, 100));
    const { client, calls } = scripted(turns);
    let n = 0;
    const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool: async () => ({ text: "ok", isError: false }), maxToolCalls: 12, tokenBudget: 1e9, budgetExhausted: () => ++n >= 2 });
    expect(r.stop).toBe("budget");
    expect(calls).toHaveLength(2);
  });

  it("a callTool that throws ends the loop with stop 'error', keeping the token counts", async () => {
    const { client, calls } = scripted([msg("tool_use", [toolUse("a", "search_trips", {})]), msg("end_turn", [{ type: "text", text: "x" }])]);
    const r = await runAgentLoop({ claude: client, model: "m", system: "s", userMessage: "u", tools: [], callTool: async () => { throw new Error("transport closed"); }, maxToolCalls: 12, tokenBudget: 1e9 });
    expect(r).toMatchObject({ stop: "error", error: "transport closed", toolCalls: 1, inputTokens: 100 });
    expect(calls).toHaveLength(1);
  });
});
