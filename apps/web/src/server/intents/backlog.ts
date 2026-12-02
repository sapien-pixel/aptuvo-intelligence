import { estimateCostUsd } from "../ai/usage";
import { BATCH_SIZE } from "./constants";
import type { LabelResult } from "./label";
import { countPending } from "./pending";

const INPUT_TOKENS_PER_SESSION = 400;
const INPUT_TOKENS_PER_BATCH = 1500;
const OUTPUT_TOKENS_PER_SESSION = 60;

export type BacklogEstimate = { sessions: number; batches: number; inputTokens: number; outputTokens: number; usd: number };

export function estimateFor(sessions: number): BacklogEstimate {
  const batches = Math.ceil(sessions / BATCH_SIZE);
  const inputTokens = sessions * INPUT_TOKENS_PER_SESSION + batches * INPUT_TOKENS_PER_BATCH;
  const outputTokens = sessions * OUTPUT_TOKENS_PER_SESSION;
  return { sessions, batches, inputTokens, outputTokens, usd: estimateCostUsd(inputTokens, outputTokens) };
}

export async function estimateBacklog(projectId: string): Promise<BacklogEstimate> {
  return estimateFor(await countPending(projectId));
}

export const MAX_ZERO_PROGRESS_RUNS = 3;
const LEASE_WAIT_MS = 5000;

export type BacklogDeps = {
  label: () => Promise<LabelResult>;
  pending: () => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

/**
 * Labels until nothing is pending, the project has too few sessions to seed, or 3 runs in a row
 * label nothing. "done" alone is not "nothing left" (a failed seed call also reports it), so the
 * pending count decides.
 */
export async function runBacklog(deps: BacklogDeps): Promise<{ labelled: number; runs: number; stoppedBy: string }> {
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  let labelled = 0;
  let runs = 0;
  let zero = 0;
  for (;;) {
    if ((await deps.pending()) === 0) return { labelled, runs, stoppedBy: "empty" };
    const r = await deps.label();
    runs++;
    labelled += r.labelled;
    deps.log?.(`run ${runs}: labelled ${r.labelled}, skipped ${r.skipped}, stopped by ${r.stoppedBy}`);
    if (r.stoppedBy === "too_few") return { labelled, runs, stoppedBy: "too_few" };
    zero = r.labelled === 0 ? zero + 1 : 0;
    if (zero >= MAX_ZERO_PROGRESS_RUNS) return { labelled, runs, stoppedBy: "no_progress" };
    if (r.stoppedBy === "lease") await sleep(LEASE_WAIT_MS);
  }
}
