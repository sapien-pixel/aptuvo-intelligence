import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../db/client";
import { intents } from "../db/schema";
import type { Intent } from "./store";

const MAX_HOPS = 10;

/** The intent `id` finally resolves to once merges are followed, or `id` itself if unknown. */
export function resolveIntent(all: Intent[], id: string): string {
  const byId = new Map(all.map((i) => [i.id, i]));
  let cur = id;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const next = byId.get(cur)?.mergedInto;
    if (!next) return cur;
    cur = next;
  }
  return cur;
}

/** The target plus every intent that resolves to it. */
export function expandIntent(all: Intent[], targetId: string): string[] {
  const ids = all.filter((i) => i.id !== targetId && resolveIntent(all, i.id) === targetId).map((i) => i.id);
  return [targetId, ...ids];
}

/**
 * Re-keys rows from merged intents to their targets, combining rows that land on the same
 * intent with `add`. Order follows each target's first appearance.
 */
export function foldCounts<T extends { intentId: string }>(all: Intent[], rows: T[], add: (a: T, b: T) => T): T[] {
  const out = new Map<string, T>();
  for (const row of rows) {
    const target = resolveIntent(all, row.intentId);
    const moved = { ...row, intentId: target };
    const prev = out.get(target);
    out.set(target, prev ? { ...add(prev, moved), intentId: target } : moved);
  }
  return [...out.values()];
}

export type MergeOutcome = "ok" | "not-found" | "invalid";

/**
 * Merges `sourceId` into `targetId` (both of `projectId`) in one transaction, re-pointing
 * everything already merged into the source. Self-merges and merges into or of an already merged
 * intent are invalid; an id outside the project is not found.
 */
export async function mergeIntent(projectId: string, sourceId: string, targetId: string): Promise<MergeOutcome> {
  return getDb().transaction(async (tx) => {
    const find = async (id: string) =>
      (await tx.select().from(intents).where(and(eq(intents.id, id), eq(intents.projectId, projectId))).for("update"))[0];
    const source = await find(sourceId);
    const target = await find(targetId);
    if (!source || !target) return "not-found";
    if (source.id === target.id || source.mergedInto || target.mergedInto) return "invalid";
    const set = { mergedInto: target.id, updatedAt: new Date() };
    await tx.update(intents).set(set).where(and(eq(intents.projectId, projectId), eq(intents.mergedInto, source.id)));
    await tx.update(intents).set(set).where(and(eq(intents.id, source.id), isNull(intents.mergedInto)));
    return "ok";
  });
}

/** Sets label and description; false if the intent is not in the project. */
export async function updateIntentText(
  projectId: string,
  id: string,
  label: string,
  description?: string,
): Promise<boolean> {
  const rows = await getDb()
    .update(intents)
    .set({ label, ...(description !== undefined && { description }), updatedAt: new Date() })
    .where(and(eq(intents.id, id), eq(intents.projectId, projectId)))
    .returning({ id: intents.id });
  return rows.length > 0;
}
