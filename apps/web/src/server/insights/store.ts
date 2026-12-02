import { and, desc, eq } from "drizzle-orm";
import type { ClaudeLike } from "../ai/claude";
import { getDb } from "../db/client";
import { insights } from "../db/schema";
import { SEED_MIN_SESSIONS } from "../intents/constants";
import { countPending, endedSessionCount } from "../intents/pending";
import { listIntents } from "../intents/store";
import { insightWindows } from "./window";
import { type BriefingPayload, writeBriefing } from "./write";

/** "Refresh now" is allowed once per this long per project. */
export const REFRESH_COOLDOWN_MS = 600_000;

export type StoredInsights = { payload: BriefingPayload; writtenBy: "claude" | "template"; createdAt: Date };

/** The stored Briefing for a window end ('YYYY-MM-DD'), or null. */
export async function getInsights(projectId: string, windowEnd: string): Promise<StoredInsights | null> {
  const [row] = await getDb()
    .select({ payload: insights.payload, writtenBy: insights.writtenBy, createdAt: insights.createdAt })
    .from(insights)
    .where(and(eq(insights.projectId, projectId), eq(insights.windowEnd, windowEnd)))
    .limit(1);
  return row ? { ...row, payload: row.payload as BriefingPayload } : null;
}

/** The project's most recently written Briefing (any window), or null. Shown while today's is being written. */
export async function getLatestInsights(projectId: string): Promise<StoredInsights | null> {
  const [row] = await getDb()
    .select({ payload: insights.payload, writtenBy: insights.writtenBy, createdAt: insights.createdAt })
    .from(insights)
    .where(eq(insights.projectId, projectId))
    .orderBy(desc(insights.windowEnd))
    .limit(1);
  return row ? { ...row, payload: row.payload as BriefingPayload } : null;
}

async function lastWrittenAt(projectId: string): Promise<Date | null> {
  const [row] = await getDb()
    .select({ createdAt: insights.createdAt })
    .from(insights)
    .where(eq(insights.projectId, projectId))
    .orderBy(desc(insights.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

/**
 * Writes today's Briefing unless a row for today's window already exists ("fresh"). `force`
 * (Refresh now) rewrites it, but at most once per REFRESH_COOLDOWN_MS per project ("cooldown").
 * `rewrite` (the daily worker, after labelling) always rewrites it.
 */
export async function refreshInsights(
  deps: { claude: ClaudeLike | null; write?: typeof writeBriefing },
  projectId: string,
  { force = false, rewrite = false, now = new Date() }: { force?: boolean; rewrite?: boolean; now?: Date } = {},
): Promise<"written" | "fresh" | "cooldown"> {
  const { windowEnd } = insightWindows(now);
  if (force && !rewrite) {
    const last = await lastWrittenAt(projectId);
    if (last && now.getTime() - last.getTime() < REFRESH_COOLDOWN_MS) return "cooldown";
  } else if (!rewrite && (await getInsights(projectId, windowEnd))) {
    return "fresh";
  }
  const { payload, writtenBy } = await (deps.write ?? writeBriefing)({ claude: deps.claude }, projectId, now);
  await getDb()
    .insert(insights)
    .values({ projectId, windowEnd, payload, writtenBy, createdAt: now })
    .onConflictDoUpdate({
      target: [insights.projectId, insights.windowEnd],
      set: { payload, writtenBy, createdAt: now },
    });
  return "written";
}

/**
 * Labelling still to come for sessions inside the insight window (they started before its end)?
 * Only when labelling can catch up: Claude is on, and the project has intents or enough ended
 * sessions to seed them.
 */
async function labelsStillComing(claude: ClaudeLike | null, projectId: string, now: Date): Promise<boolean> {
  if (!claude) return false;
  const startedBeforeMs = insightWindows(now).current.to.getTime();
  if ((await countPending(projectId, now, { startedBeforeMs })) === 0) return false;
  return (await listIntents(projectId)).length > 0 || (await endedSessionCount(projectId, now)) >= SEED_MIN_SESSIONS;
}

/**
 * The Briefing page's write of a missing row: skipped ("pending") while sessions in the window
 * still wait for labels, since unlabelled sessions read as a drop in their intent. The page shows
 * the previous row meanwhile; labelling on view clears them and a later view writes it.
 */
export async function refreshInsightsOnView(
  deps: { claude: ClaudeLike | null; write?: typeof writeBriefing },
  projectId: string,
  now: Date = new Date(),
): Promise<"written" | "fresh" | "cooldown" | "pending"> {
  if (await labelsStillComing(deps.claude, projectId, now)) return "pending";
  return refreshInsights(deps, projectId, { now });
}
