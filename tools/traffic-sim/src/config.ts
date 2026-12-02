/** Simulator model. Override with SIM_MODEL or --model. */
export const DEFAULT_SIM_MODEL = "claude-haiku-5-5";

export const DEFAULT_SESSIONS = 15;
/** Spend cap per run: total input + output tokens. */
export const DEFAULT_MAX_TOKENS = 400_000;
export const MAX_TOOL_CALLS_PER_SESSION = 12;
export const MAX_TOKENS_PER_TURN = 2048;

/** USD per 1M tokens. */
export const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export type Env = Record<string, string | undefined>;

export function resolveModel(cliModel: string | undefined, env: Env): string {
  return cliModel || env.SIM_MODEL || DEFAULT_SIM_MODEL;
}

/** Estimated USD cost, or null when the model has no price entry. */
export function estimateCost(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

/** Tokens per session assumed for a backfill estimate when `--estimate-from` is not given. */
export const DEFAULT_ESTIMATE_TOKENS_PER_SESSION = 6_000;
/** Share of a session's tokens assumed to be input (the agent loop resends the conversation each turn). */
export const ESTIMATE_INPUT_SHARE = 0.9;

/**
 * Cost estimate for `sessions` × `tokensPerSession`: `cost` at ESTIMATE_INPUT_SHARE input tokens,
 * `maxCost` if every token were billed as output. Both null when the model has no price entry.
 */
export function estimateRunCost(model: string, sessions: number, tokensPerSession: number): { tokens: number; cost: number | null; maxCost: number | null } {
  const tokens = sessions * tokensPerSession;
  const input = Math.round(tokens * ESTIMATE_INPUT_SHARE);
  return { tokens, cost: estimateCost(model, input, tokens - input), maxCost: estimateCost(model, 0, tokens) };
}
