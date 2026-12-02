import { EventBatchSchema, EventSchema } from "@tributary/schema";
import type { ClickHouseClient } from "@clickhouse/client";
import { getClickHouse } from "../clickhouse";
import { resolveProjectKey, type KeyKind } from "../keys";
import { SAMPLE_PROJECT_ID } from "../sample/public";
import { chTime, toRow, type EventsRow } from "./to-row";

export const MAX_BODY_BYTES = 1_048_576;

export type IngestResponse =
  | { accepted: number; rejected: { index: number; reason: string }[] }
  | { error: string };

export type IngestResult = { status: number; body: IngestResponse };

function fail(status: number, error: string): IngestResult {
  return { status, body: { error } };
}

export function bearerKey(authorization: string | null): string | null {
  return /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")?.[1] ?? null;
}

export const PUBLISHABLE_TYPES: ReadonlySet<string> = new Set(["widget_view", "widget_action"]);
export const PUBLISHABLE_REJECTION = "event type not allowed for publishable key";
export const SAMPLE_REJECTION = "sample project accepts synthetic events only";

// Returns the project and key kind for a valid API key, or null.
export async function authenticate(
  authorization: string | null,
): Promise<{ projectId: string; kind: KeyKind } | null> {
  const key = bearerKey(authorization);
  return key ? resolveProjectKey(key) : null;
}

export async function handleIngest(input: {
  authorization: string | null;
  bodyText: string;
  now?: Date;
}, deps?: { clickhouse?: Pick<ClickHouseClient, "insert"> }): Promise<IngestResult> {
  const auth = await authenticate(input.authorization);
  if (!auth) return fail(401, "invalid or missing API key");
  return processBody({ ...auth, bodyText: input.bodyText, now: input.now }, deps);
}

export async function processBody(input: {
  projectId: string;
  kind: KeyKind;
  bodyText: string;
  now?: Date;
}, deps?: { clickhouse?: Pick<ClickHouseClient, "insert"> }): Promise<IngestResult> {
  const now = input.now ?? new Date();
  const projectId = input.projectId;

  if (Buffer.byteLength(input.bodyText, "utf8") > MAX_BODY_BYTES) {
    return fail(413, "body exceeds 1 MB");
  }

  let json: unknown;
  try {
    json = JSON.parse(input.bodyText);
  } catch {
    return fail(400, "body is not valid JSON");
  }
  const batch = EventBatchSchema.safeParse(json);
  if (!batch.success) return fail(400, "invalid batch shape");

  const rows: EventsRow[] = [];
  const rejected: { index: number; reason: string }[] = [];
  batch.data.events.forEach((raw, index) => {
    if (input.kind === "publishable") {
      const type = (raw as { type?: unknown } | null)?.type;
      if (typeof type !== "string" || !PUBLISHABLE_TYPES.has(type)) {
        rejected.push({ index, reason: PUBLISHABLE_REJECTION });
        return;
      }
    }
    const parsed = EventSchema.safeParse(raw);
    if (parsed.success) {
      // Anyone can read the sample, so a real session must never be stored in it.
      if (projectId === SAMPLE_PROJECT_ID && parsed.data.is_synthetic !== true) {
        rejected.push({ index, reason: SAMPLE_REJECTION });
        return;
      }
      rows.push(toRow(parsed.data, projectId, now, { publishable: input.kind === "publishable" }));
    } else {
      const issue = parsed.error.issues[0];
      const path = issue.path.join(".");
      const reason = (path ? `${path}: ${issue.message}` : issue.message).slice(0, 200);
      rejected.push({ index, reason });
    }
  });

  const ch = deps?.clickhouse ?? getClickHouse();
  if (rows.length > 0) {
    try {
      await ch.insert({ table: "events", format: "JSONEachRow", values: rows });
    } catch (err) {
      console.error("ingest: events insert failed", err);
      return fail(503, "storage_unavailable");
    }
  }
  if (rejected.length > 0) {
    const counts = new Map<string, number>();
    for (const r of rejected) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
    try {
      await ch.insert({
        table: "ingest_rejections",
        format: "JSONEachRow",
        values: [...counts].map(([reason, count]) => ({
          project_id: projectId,
          at: chTime(now),
          reason,
          count,
        })),
      });
    } catch (err) {
      // Best-effort: events are already stored, so don't fail the request.
      console.error("ingest: rejections insert failed", err);
    }
  }

  return { status: 200, body: { accepted: rows.length, rejected } };
}
