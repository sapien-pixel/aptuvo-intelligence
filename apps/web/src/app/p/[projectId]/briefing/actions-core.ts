import type { ClaudeLike } from "../../../../server/ai/claude";
import type { AppSession } from "../../../../server/auth";
import { getLatestInsights, REFRESH_COOLDOWN_MS, refreshInsights } from "../../../../server/insights/store";
import { hasWriteAccess } from "../../../../server/projects";

export type RefreshResult = { ok: true } | { ok: false; message: string };

const READ_ONLY: RefreshResult = { ok: false, message: "This project is read-only." };

/**
 * The Refresh now action: rewriting the Briefing calls Claude, so it needs a session and write
 * access. Claude is only looked up once both pass, so read-only viewers never reach it.
 */
export async function refreshBriefingForViewer(
  deps: { getSession: () => Promise<AppSession | null>; getClaude: () => ClaudeLike | null; now?: Date },
  projectId: string,
): Promise<RefreshResult> {
  if (!(await hasWriteAccess(projectId, { getSession: deps.getSession }))) return READ_ONLY;
  return refreshBriefingCore({ claude: deps.getClaude(), now: deps.now }, projectId);
}

/** Rewrites the Briefing now, at most once per cooldown. Callers check write access first. */
export async function refreshBriefingCore(
  deps: { claude: ClaudeLike | null; now?: Date },
  projectId: string,
): Promise<RefreshResult> {
  const now = deps.now ?? new Date();
  const outcome = await refreshInsights({ claude: deps.claude }, projectId, { force: true, now });
  if (outcome !== "cooldown") return { ok: true };
  const last = await getLatestInsights(projectId);
  const waitMs = last ? REFRESH_COOLDOWN_MS - (now.getTime() - last.createdAt.getTime()) : REFRESH_COOLDOWN_MS;
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  return { ok: false, message: `Refreshed recently — try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` };
}
