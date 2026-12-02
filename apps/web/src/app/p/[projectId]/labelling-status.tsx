import { after } from "next/server";
import { Suspense } from "react";
import { getClaude } from "@/server/ai/claude";
import { ON_VIEW_BATCHES, SEED_MIN_SESSIONS, WORK_TIME_BUDGET_MS } from "@/server/intents/constants";
import { labelProject } from "@/server/intents/label";
import { countPending, endedSessionCount } from "@/server/intents/pending";
import { listIntents } from "@/server/intents/store";
import { shouldLabelOnView } from "./labelling-on-view";

type State = { pending: number; early: boolean };

async function loadState(projectId: string, canWrite: boolean): Promise<State | null> {
  // Read-only viewers start no labelling (it calls Claude) and see no labelling progress.
  if (!canWrite) return null;
  try {
    const claude = getClaude();
    if (!claude) return null;
    const pending = await countPending(projectId);
    if (shouldLabelOnView({ canWrite, pending })) {
      after(async () => {
        try {
          // Newest first: the session someone just ran is the one they look for.
          await labelProject({ claude }, projectId, {
            maxBatches: ON_VIEW_BATCHES,
            timeBudgetMs: WORK_TIME_BUDGET_MS,
            order: "newest",
          });
        } catch (e) {
          console.error("labelling on view failed", e);
        }
      });
    }
    const early =
      (await listIntents(projectId)).length === 0 && (await endedSessionCount(projectId)) < SEED_MIN_SESSIONS;
    return { pending, early };
  } catch (e) {
    console.error("labelling status failed", e);
    return null;
  }
}

type Props = { projectId: string; canWrite: boolean };

async function Status({ projectId, canWrite }: Props) {
  const state = await loadState(projectId, canWrite);
  if (!state) return null;
  if (state.early) return <p className="text-xs text-text-muted">Intents appear after about 20 sessions.</p>;
  if (state.pending > 0) return <p className="text-xs tabular-nums text-text-muted">Labelling {state.pending} new sessions…</p>;
  return null;
}

/**
 * For writers, kicks off labelling after the response and shows its progress; for read-only
 * viewers, renders nothing. Streams in behind its own Suspense boundary, so pages never wait on
 * it, and never throws into the page.
 */
export function LabellingStatus({ projectId, canWrite }: Props) {
  return (
    <Suspense fallback={null}>
      <Status projectId={projectId} canWrite={canWrite} />
    </Suspense>
  );
}
