import { type AnalyticsFilters, withIntent } from "@/server/analytics/filters";
import { resolveIntent } from "@/server/intents/merge";
import { type Intent, listIntents } from "@/server/intents/store";

/**
 * Loads the project's intents and applies the `intent` URL param to `f`. `all` includes merged
 * intents (for folding breakdowns); `active` feeds the filter select, whose selection is the
 * intent the param finally resolves to.
 */
export async function loadIntentFilter<F extends AnalyticsFilters & { intent?: string }>(projectId: string, f: F) {
  const all = await listIntents(projectId, { includeMerged: true });
  const selected = f.intent ? resolveIntent(all, f.intent) : undefined;
  return {
    f: withIntent(f, all),
    all,
    active: all.filter((i) => !i.mergedInto),
    /** Value for the filter bar and links; undefined when no intent filter is set. */
    intent: selected,
  };
}

/** Label for a raw intent id (merges followed); '' is "Not yet labelled". */
export function intentLabel(all: Intent[], intentId: string): string {
  if (!intentId) return "Not yet labelled";
  const id = resolveIntent(all, intentId);
  return all.find((i) => i.id === id)?.label ?? "Unknown intent";
}
