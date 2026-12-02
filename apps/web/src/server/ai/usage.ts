import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { aiUsage } from "../db/schema";
import { DAILY_TOKEN_BUDGET } from "../intents/constants";

const USD_PER_MTOK_INPUT = 0.1;
const USD_PER_MTOK_OUTPUT = 0.5;

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens * USD_PER_MTOK_INPUT + outputTokens * USD_PER_MTOK_OUTPUT) / 1_000_000;
}

/** The current UTC day as 'YYYY-MM-DD' (the ai_usage `day` column). */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function recordUsage(
  projectId: string,
  input: number,
  output: number,
  day: string = todayUtc(),
): Promise<void> {
  await getDb()
    .insert(aiUsage)
    .values({ projectId, day, inputTokens: input, outputTokens: output })
    .onConflictDoUpdate({
      target: [aiUsage.projectId, aiUsage.day],
      set: {
        inputTokens: sql`${aiUsage.inputTokens} + excluded.input_tokens`,
        outputTokens: sql`${aiUsage.outputTokens} + excluded.output_tokens`,
      },
    });
}

/** Tokens left today (input + output) under the per-project daily budget. */
export async function remainingBudget(projectId: string, day: string = todayUtc()): Promise<number> {
  const [row] = await getDb()
    .select({ input: aiUsage.inputTokens, output: aiUsage.outputTokens })
    .from(aiUsage)
    .where(and(eq(aiUsage.projectId, projectId), eq(aiUsage.day, day)));
  return DAILY_TOKEN_BUDGET - (row ? row.input + row.output : 0);
}
