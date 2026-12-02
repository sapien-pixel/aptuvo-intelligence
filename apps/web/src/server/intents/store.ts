import { and, asc, eq, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { getClickHouse } from "../clickhouse";
import { getDb } from "../db/client";
import { intents } from "../db/schema";
import { chTime } from "../ingest/to-row";
import { MAX_ACTIVE_INTENTS } from "./constants";

export type Intent = {
  id: string;
  label: string;
  description: string;
  mergedInto: string | null;
  createdBy: "claude" | "user";
};

/** A label compared ignoring case, punctuation and repeated whitespace. */
export function normalizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

const columns = {
  id: intents.id,
  label: intents.label,
  description: intents.description,
  mergedInto: intents.mergedInto,
  createdBy: intents.createdBy,
};

/** The project's intents, oldest first; merged ones only with `includeMerged`. */
export async function listIntents(projectId: string, { includeMerged = false } = {}): Promise<Intent[]> {
  return getDb()
    .select(columns)
    .from(intents)
    .where(and(eq(intents.projectId, projectId), includeMerged ? undefined : isNull(intents.mergedInto)))
    .orderBy(asc(intents.createdAt), asc(intents.id));
}

/**
 * Resolves each item to an active intent: an existing one with the same normalized label, or a
 * new one while the project is under MAX_ACTIVE_INTENTS (items past the cap are dropped).
 * Returns the resolved intents in item order, each once.
 */
export async function createIntents(
  projectId: string,
  items: { label: string; description: string }[],
  createdBy: "claude" | "user",
): Promise<Intent[]> {
  const active = await listIntents(projectId);
  const byLabel = new Map(active.map((i) => [normalizeLabel(i.label), i]));
  let count = active.length;
  const out = new Map<string, Intent>();
  for (const item of items) {
    const label = item.label.trim();
    const key = normalizeLabel(label);
    if (!key) continue;
    let intent = byLabel.get(key);
    if (!intent) {
      if (count >= MAX_ACTIVE_INTENTS) continue;
      [intent] = await getDb()
        .insert(intents)
        .values({ id: `int_${nanoid()}`, projectId, label, description: item.description.trim(), createdBy })
        .returning(columns);
      byLabel.set(key, intent!);
      count++;
    }
    out.set(intent!.id, intent!);
  }
  return [...out.values()];
}

export type LabelRow = {
  projectId: string;
  firstEventId: string;
  sessionId: string;
  intentId: string;
  goal: string;
  confidence: number;
  provisional: boolean;
  lastEventMs: number;
  classifiedAt: Date;
  model: string;
};

export async function writeLabels(rows: LabelRow[]): Promise<void> {
  if (rows.length === 0) return;
  await getClickHouse().insert({
    table: "session_intents",
    format: "JSONEachRow",
    values: rows.map((r) => ({
      project_id: r.projectId,
      first_event_id: r.firstEventId,
      session_id: r.sessionId,
      intent_id: r.intentId,
      goal: r.goal,
      confidence: r.confidence,
      provisional: r.provisional ? 1 : 0,
      last_event_ms: r.lastEventMs,
      classified_at: chTime(r.classifiedAt),
      model: r.model,
    })),
  });
}
