import type { ClientKind } from "@tributary/schema";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { sessionScopeSql } from "./filters";

export type Retention = {
  /** Oldest first. `pct[k]` is null for weeks after the current one, and for empty cohorts. */
  cohorts: { week: string; size: number; pct: (number | null)[] }[];
};

export const RETENTION_WEEKS = 9;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Midnight UTC of the Monday starting the UTC week that contains `d`. */
function mondayMs(d: Date): number {
  const day = Math.floor(d.getTime() / DAY_MS);
  const sinceMonday = (new Date(day * DAY_MS).getUTCDay() + 6) % 7;
  return (day - sinceMonday) * DAY_MS;
}

/**
 * Weekly cohorts of identified users for the last 9 UTC weeks, ending with the current one. A
 * user's cohort is the week of their first-ever session on the filtered client (synthetic sessions
 * only when included); `pct[k]` is the share of the cohort with a session in week cohort + k. The
 * date range filter doesn't apply. One pass over `sessions`: each user's distinct session weeks are
 * collected, then expanded into (cohort, k) rows.
 */
export async function getRetention(p: {
  projectId: string;
  client: ClientKind | "all";
  includeSynthetic: boolean;
  now?: Date;
}): Promise<Retention> {
  const currentMs = mondayMs(p.now ?? new Date());
  const firstMs = currentMs - (RETENTION_WEEKS - 1) * WEEK_MS;
  const firstWeek = new Date(firstMs).toISOString().slice(0, 10);

  const rows = await run<{ cohort_week: string; k: number; users: string | number }>(
    `WITH ${SESSIONS_CTE}
     SELECT toString(cohort) AS cohort_week, intDiv(dateDiff('day', cohort, wk), 7) AS k, count() AS users
     FROM (
       SELECT user_id, groupUniqArray(wk) AS wks, min(wk) AS cohort
       FROM (
         SELECT user_id, toMonday(fromUnixTimestamp64Milli(started_ms, 'UTC')) AS wk
         FROM sessions
         WHERE user_id IS NOT NULL AND ${sessionScopeSql}
       )
       GROUP BY user_id
       HAVING cohort >= toDate({firstWeek:String})
     )
     ARRAY JOIN wks AS wk
     GROUP BY cohort_week, k`,
    { projectId: p.projectId, client: p.client, includeSynthetic: p.includeSynthetic, intentIds: [], firstWeek },
  );

  const counts = new Map(rows.map((r) => [`${r.cohort_week}/${Number(r.k)}`, Number(r.users)]));
  const cohorts = Array.from({ length: RETENTION_WEEKS }, (_, i) => {
    const week = new Date(firstMs + i * WEEK_MS).toISOString().slice(0, 10);
    const size = counts.get(`${week}/0`) ?? 0;
    const pct = Array.from({ length: RETENTION_WEEKS }, (_, k) =>
      size === 0 || i + k >= RETENTION_WEEKS ? null : (counts.get(`${week}/${k}`) ?? 0) / size,
    );
    return { week, size, pct };
  });
  return { cohorts };
}
