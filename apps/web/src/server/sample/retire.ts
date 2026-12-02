import { getClickHouse } from "../clickhouse";
import { seedTargetCheck, type SeedTargetResult } from "./seed-target";

/** How far back `retire-sample-script --before` may reach. */
export const RETIRE_MAX_AGE_DAYS = 30;

export type RetireCutoff = { ok: true; before: Date } | { ok: false; message: string };

/**
 * Validates `--before`: an ISO time that is not in the future and at most 30 days ago (the
 * backfill's start time, noted just before it ran).
 */
export function checkRetireCutoff(input: string | undefined, now: Date): RetireCutoff {
  const ms = input ? Date.parse(input) : NaN;
  if (!input || Number.isNaN(ms) || !/^\d{4}-\d{2}-\d{2}T/.test(input)) {
    return { ok: false, message: "--before must be an ISO time, e.g. 2026-11-27T09:00:00Z" };
  }
  if (ms > now.getTime()) return { ok: false, message: `Refusing: --before ${input} is in the future.` };
  if (ms < now.getTime() - RETIRE_MAX_AGE_DAYS * 24 * 3_600_000) {
    return { ok: false, message: `Refusing: --before ${input} is more than ${RETIRE_MAX_AGE_DAYS} days ago.` };
  }
  return { ok: true, before: new Date(ms) };
}

/** Rows of the project received (ingested) before `before`. */
export async function countEventsBefore(projectId: string, before: Date): Promise<number> {
  const rs = await getClickHouse().query({
    query: `SELECT count() AS n FROM events
      WHERE project_id = {p:String} AND received_at < fromUnixTimestamp64Milli({before:Int64}, 'UTC')`,
    query_params: { p: projectId, before: before.getTime() },
    format: "JSONEachRow",
  });
  const [row] = await rs.json<{ n: string }>();
  return Number(row?.n ?? 0);
}

/** Deletes the project's rows received before `before`, waiting for the mutation to finish. */
export async function deleteEventsBefore(projectId: string, before: Date): Promise<void> {
  await getClickHouse().command({
    query: `ALTER TABLE events DELETE
      WHERE project_id = {p:String} AND received_at < fromUnixTimestamp64Milli({before:Int64}, 'UTC')`,
    query_params: { p: projectId, before: before.getTime() },
    clickhouse_settings: { mutations_sync: "2" },
  });
}

/**
 * Whether retire-sample-script may count, and may delete. Counting is read-only, so it needs only
 * what seedTargetCheck needs for a non-local target besides --yes (every variable set explicitly).
 * Deleting needs --yes, plus seedTargetCheck's full approval.
 */
export function retireTargetCheck(
  source: Record<string, string | undefined>,
  argv: readonly string[],
): { postgresHost: string; clickhouseHost: string; count: SeedTargetResult; remove: SeedTargetResult } {
  const count = seedTargetCheck(source, [...argv, "--yes"]);
  const target = seedTargetCheck(source, argv);
  const remove: SeedTargetResult =
    target.ok && !argv.includes("--yes")
      ? { ok: false, postgresHost: target.postgresHost, clickhouseHost: target.clickhouseHost, message: "Nothing deleted. Re-run with --yes to delete them." }
      : target;
  return { postgresHost: count.postgresHost, clickhouseHost: count.clickhouseHost, count, remove };
}
