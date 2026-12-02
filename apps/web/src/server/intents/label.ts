import { AI_MODEL, AiError, callTool, type ClaudeLike } from "../ai/claude";
import {
  BATCH_SIZE,
  MAX_ACTIVE_INTENTS,
  SEED_MIN_SESSIONS,
  SEED_SAMPLE,
  SEED_SUMMARY_MAX_CHARS,
  SUMMARY_MAX_CHARS,
  WORK_TIME_BUDGET_MS,
} from "./constants";
import { acquireLeaseToken, releaseLease, type Lease } from "./lease";
import {
  countPending,
  endedSessionCount,
  pendingSessions,
  recentEndedSessionIds,
  type PendingOrder,
  type PendingSession,
} from "./pending";
import { assignPrompt, assignSchema, seedPrompt, seedSchema } from "./prompts";
import { createIntents, listIntents, normalizeLabel, writeLabels, type Intent, type LabelRow } from "./store";
import { buildSummaries } from "./summary";

const MAX_TOKENS = 4096;

export type LabelResult = {
  labelled: number;
  skipped: number;
  seeded: boolean;
  stoppedBy: "done" | "batches" | "time" | "budget" | "lease" | "too_few";
};

type Deps = { claude: ClaudeLike; now?: Date };
type Opts = { maxBatches: number; ignoreBudget?: boolean; timeBudgetMs?: number; order?: PendingOrder };

/**
 * Labels a project's pending sessions (spec §5.4) under its lease: seeds intents first when it
 * has none, then assigns-or-creates in batches of BATCH_SIZE. A batch whose Claude call fails
 * (api/invalid) is skipped for this run; a spent budget stops the run.
 */
export async function labelProject(deps: Deps, projectId: string, opts: Opts): Promise<LabelResult> {
  const result: LabelResult = { labelled: 0, skipped: 0, seeded: false, stoppedBy: "done" };
  const lease = await acquireLeaseToken(projectId);
  if (!lease) return { ...result, stoppedBy: "lease" };
  try {
    return await labelUnderLease(deps, projectId, opts, result, lease);
  } finally {
    await releaseLease(projectId, lease.token);
  }
}

async function labelUnderLease(
  deps: Deps,
  projectId: string,
  opts: Opts,
  result: LabelResult,
  lease: Lease,
): Promise<LabelResult> {
  // Once the lease has expired another run may hold it, so this run must not write.
  const leaseLost = () => Date.now() >= lease.expiresAtMs;
  const now = deps.now ?? new Date();
  const started = Date.now();
  const timeBudgetMs = opts.timeBudgetMs ?? WORK_TIME_BUDGET_MS;
  const call = { claude: deps.claude, projectId };
  const callOpts = { ignoreBudget: opts.ignoreBudget };

  let intents = await listIntents(projectId);
  if (intents.length === 0) {
    if ((await countPending(projectId, now)) === 0) return result;
    if ((await endedSessionCount(projectId, now)) < SEED_MIN_SESSIONS) return { ...result, stoppedBy: "too_few" };
    const sample = await buildSummaries(projectId, await recentEndedSessionIds(projectId, SEED_SAMPLE, now), SEED_SUMMARY_MAX_CHARS);
    try {
      const seed = await callTool(call, { ...seedPrompt(sample), schema: seedSchema, maxTokens: MAX_TOKENS }, callOpts);
      if (leaseLost()) return { ...result, stoppedBy: "lease" };
      await createIntents(projectId, seed.intents, "claude");
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      return { ...result, stoppedBy: e.kind === "budget" ? "budget" : "done" };
    }
    result.seeded = true;
    intents = await listIntents(projectId);
  }

  const attempted: string[] = [];
  for (let batches = 0; ; batches++) {
    const batch = await pendingSessions(projectId, BATCH_SIZE, now, attempted, opts.order);
    if (batch.length === 0) return { ...result, stoppedBy: "done" };
    if (batches >= opts.maxBatches) return { ...result, stoppedBy: "batches" };
    if (batches > 0 && Date.now() - started >= timeBudgetMs) return { ...result, stoppedBy: "time" };
    attempted.push(...batch.map((s) => s.firstEventId));

    const summaries = await buildSummaries(projectId, batch.map((s) => s.sessionId), SUMMARY_MAX_CHARS);
    const allowNew = intents.length < MAX_ACTIVE_INTENTS;
    let labels;
    try {
      ({ labels } = await callTool(
        call,
        { ...assignPrompt(intents, summaries, allowNew), schema: assignSchema, maxTokens: MAX_TOKENS },
        callOpts,
      ));
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      if (e.kind === "budget") return { ...result, stoppedBy: "budget" };
      result.skipped += batch.length;
      continue;
    }

    if (leaseLost()) return { ...result, stoppedBy: "lease" };

    // New intents proposed in this batch, created (or folded onto existing ones) together.
    const proposals = allowNew ? labels.filter((l) => !l.intent_id && l.new_intent).map((l) => l.new_intent!) : [];
    const byLabel = new Map((await createIntents(projectId, proposals, "claude")).map((i) => [normalizeLabel(i.label), i]));
    intents = await listIntents(projectId);
    const activeIds = new Set(intents.map((i) => i.id));

    const inBatch = new Map<string, PendingSession>(batch.filter((s) => summaries.has(s.sessionId)).map((s) => [s.sessionId, s]));
    const rows: LabelRow[] = [];
    for (const l of labels) {
      const session = inBatch.get(l.session_id);
      if (!session) continue;
      let intent: Intent | undefined;
      if (l.intent_id) intent = activeIds.has(l.intent_id) ? intents.find((i) => i.id === l.intent_id) : undefined;
      else if (l.new_intent) intent = byLabel.get(normalizeLabel(l.new_intent.label));
      if (!intent) continue;
      inBatch.delete(l.session_id);
      rows.push({
        projectId,
        firstEventId: session.firstEventId,
        sessionId: session.sessionId,
        intentId: intent.id,
        goal: l.goal,
        confidence: l.confidence,
        provisional: session.active,
        lastEventMs: session.endedMs,
        classifiedAt: now,
        model: AI_MODEL,
      });
    }
    await writeLabels(rows);
    result.labelled += rows.length;
    result.skipped += batch.length - rows.length;
  }
}
