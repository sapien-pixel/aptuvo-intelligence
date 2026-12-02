import Anthropic from "@anthropic-ai/sdk";
import { MAX_TOKENS_PER_TURN } from "./config.js";

/** The part of the Anthropic client the simulator uses; tests and dry runs inject a fake. */
export type ClaudeLike = {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
};

export type McpToolLike = { name: string; description?: string; inputSchema: Record<string, unknown> };

/**
 * MCP tools → Claude tool definitions. The schema is passed through untouched, including the
 * `intent` property the SDK injects, so Claude fills it in and the intent gets recorded.
 */
export function mcpToolsToClaude(tools: McpToolLike[]): Anthropic.Tool[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
}

export type ToolOutcome = { text: string; isError: boolean };

export type AgentStop =
  | "end_turn"
  | "max_tokens"
  | "refusal"
  | "tool_cap"
  | "budget"
  | "rate_limited"
  | "api_error"
  | "error"
  | "other";

export type AgentResult = {
  stop: AgentStop;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
};

export type AgentLoopOptions = {
  claude: ClaudeLike;
  model: string;
  system: string;
  userMessage: string;
  tools: Anthropic.Tool[];
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
  maxToolCalls: number;
  /** Stop making requests once this session has used this many input + output tokens. */
  tokenBudget: number;
  /** A budget shared with other sessions (concurrent runs): checked after every turn, like `tokenBudget`. */
  budgetExhausted?: () => boolean;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Manual tool-use loop. Never throws: API errors end the loop with a stop reason, and so does a
 * `callTool` that throws (stop "error"). Errors meant for Claude come back as `isError` outcomes.
 */
export async function runAgentLoop(o: AgentLoopOptions): Promise<AgentResult> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: o.userMessage }];
  const r: AgentResult = { stop: "other", toolCalls: 0, inputTokens: 0, outputTokens: 0 };

  while (true) {
    let response: Anthropic.Message;
    try {
      response = await o.claude.messages.create({
        model: o.model,
        max_tokens: MAX_TOKENS_PER_TURN,
        system: o.system,
        tools: o.tools,
        tool_choice: { type: "auto" },
        output_config: { effort: "low" },
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) return { ...r, stop: "rate_limited", error: err.message };
      if (err instanceof Anthropic.APIError) return { ...r, stop: "api_error", error: err.message };
      return { ...r, stop: "error", error: err instanceof Error ? err.message : String(err) };
    }

    r.inputTokens += response.usage.input_tokens;
    r.outputTokens += response.usage.output_tokens;

    switch (response.stop_reason) {
      case "end_turn":
        return { ...r, stop: "end_turn" };
      case "max_tokens":
        // A tool_use cut off here may be truncated; never run it.
        return { ...r, stop: "max_tokens" };
      case "refusal":
        return { ...r, stop: "refusal" };
      case "tool_use":
        break;
      default:
        return { ...r, stop: "other" };
    }

    if (r.inputTokens + r.outputTokens >= o.tokenBudget || o.budgetExhausted?.()) return { ...r, stop: "budget" };

    const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (toolUses.length === 0) return { ...r, stop: "other" };

    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of toolUses) {
      if (r.toolCalls >= o.maxToolCalls) return { ...r, stop: "tool_cap" };
      r.toolCalls++;
      let outcome: ToolOutcome;
      if (!isRecord(block.input)) {
        outcome = { text: "Tool input must be a JSON object.", isError: true };
      } else {
        try {
          outcome = await o.callTool(block.name, block.input);
        } catch (err) {
          return { ...r, stop: "error", error: err instanceof Error ? err.message : String(err) };
        }
      }
      results.push(
        outcome.isError
          ? { type: "tool_result", tool_use_id: block.id, content: outcome.text, is_error: true }
          : { type: "tool_result", tool_use_id: block.id, content: outcome.text },
      );
    }
    if (r.toolCalls >= o.maxToolCalls) return { ...r, stop: "tool_cap" };
    // Every tool_result for this turn goes back in one user message.
    messages.push({ role: "user", content: results });
  }
}
