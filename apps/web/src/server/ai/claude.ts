import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { createFakeIntentClaude } from "./fake-claude";
import { recordUsage, remainingBudget } from "./usage";

export const AI_MODEL = "claude-haiku-5-5";

export type ClaudeLike = {
  messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
};

export class AiError extends Error {
  constructor(
    readonly kind: "budget" | "invalid" | "api",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "AiError";
  }
}

type Source = Record<string, string | undefined>;

/**
 * The Claude client, or null when labelling is switched off (INTENTS_ENABLED=false) or there is
 * no ANTHROPIC_API_KEY. AI_FAKE=1 returns a scripted fake, outside production only.
 */
export function getClaude(source: Source = process.env): ClaudeLike | null {
  if (source.INTENTS_ENABLED === "false") return null;
  if (source.AI_FAKE === "1" && source.NODE_ENV !== "production") return createFakeIntentClaude();
  const apiKey = source.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  // Short timeout, one retry: a slow call must not eat a 60 s function's budget.
  return new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });
}

export type CallToolParams<T> = {
  system: string;
  user: string;
  tool: { name: string; description: string; input_schema: object };
  schema: z.ZodType<T>;
  maxTokens: number;
};

/**
 * One forced-tool call: the model must answer through `tool`, its input is validated with
 * `schema` (one retry on a validation failure) and every call's tokens are recorded against the
 * project's daily budget. `ignoreBudget` is for the backlog script only.
 */
export async function callTool<T>(
  deps: { claude: ClaudeLike; projectId: string },
  p: CallToolParams<T>,
  opts: { ignoreBudget?: boolean } = {},
): Promise<T> {
  if (!opts.ignoreBudget && (await remainingBudget(deps.projectId)) <= 0) {
    throw new AiError("budget", "Daily AI token budget spent");
  }
  let lastIssue = "no tool_use block in the response";
  for (let attempt = 0; attempt < 2; attempt++) {
    let message: Anthropic.Message;
    try {
      message = await deps.claude.messages.create({
        model: AI_MODEL,
        max_tokens: p.maxTokens,
        system: p.system,
        messages: [{ role: "user", content: p.user }],
        tools: [{ ...p.tool, input_schema: p.tool.input_schema as Anthropic.Tool.InputSchema }],
        tool_choice: { type: "tool", name: p.tool.name },
      });
    } catch (e) {
      throw new AiError("api", e instanceof Error ? e.message : "Claude request failed", { cause: e });
    }
    await recordUsage(deps.projectId, message.usage.input_tokens, message.usage.output_tokens);

    const block = message.content.find((b) => b.type === "tool_use" && b.name === p.tool.name);
    if (block && block.type === "tool_use") {
      const parsed = p.schema.safeParse(block.input);
      if (parsed.success) return parsed.data;
      lastIssue = parsed.error.message;
    }
  }
  throw new AiError("invalid", `Tool input failed validation: ${lastIssue}`);
}
