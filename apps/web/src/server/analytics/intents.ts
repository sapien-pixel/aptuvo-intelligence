import type { ClientKind } from "@tributary/schema";
import { foldCounts, resolveIntent } from "../intents/merge";
import { type Intent, listIntents } from "../intents/store";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { type AnalyticsFilters, filterParams, sessionFilterSql } from "./filters";
import { TRACKS_CTE } from "./tracks";

export type IntentStat = {
  intentId: string;
  label: string;
  description: string;
  sessions: number;
  prevSessions: number;
  trend: number | "new" | null;
  success: number | null;
  madeUpId: number | null;
  converts: number | null;
};

const DAY_MS = 86_400_000;
const CLIENTS: ClientKind[] = ["chatgpt", "claude", "other"];
const EXAMPLES = 3;

type Num = string | number;
const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

/** Raw per-intent counts for one range; merges are folded afterwards in TypeScript. */
type Counts = {
  intentId: string;
  sessions: number;
  prevSessions: number;
  successes: number;
  flagged: number;
  identified: number;
  converted: number;
};

const addCounts = (a: Counts, b: Counts): Counts => ({
  intentId: a.intentId,
  sessions: a.sessions + b.sessions,
  prevSessions: a.prevSessions + b.prevSessions,
  successes: a.successes + b.successes,
  flagged: a.flagged + b.flagged,
  identified: a.identified + b.identified,
  converted: a.converted + b.converted,
});

/**
 * Per raw intent_id (labelled sessions only) over [fromMs, toMs): session count, successes
 * (no errors, not flagged, and a UI action, a placed track, or at least 2 successful tool calls),
 * flagged sessions, identified sessions and those credited with the key conversion.
 */
async function countByIntent(f: AnalyticsFilters, keyConversion: string | null, fromMs: number, toMs: number) {
  const rows = await run<{
    intent_id: string;
    sessions: Num;
    successes_n: Num;
    flagged_n: Num;
    identified: Num;
    converted: Num;
  }>(
    `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}
     SELECT intent_id, count() AS sessions,
            countIf(errors = 0 AND NOT flagged
                    AND (ui_actions > 0 OR placed_count > 0 OR tool_calls - errors >= 2)) AS successes_n,
            countIf(flagged) AS flagged_n,
            countIf(user_id IS NOT NULL) AS identified,
            countIf(user_id IS NOT NULL AND session_id IN (
              SELECT attributed_session_id FROM placed_tracks
              WHERE {keyConversion:String} != '' AND name = {keyConversion:String}
                AND attributed_session_id IS NOT NULL)) AS converted
     FROM (
       SELECT s.*, ifNull(p.n, 0) AS placed_count
       FROM sessions AS s
       LEFT JOIN (
         SELECT session_id, count() AS n FROM placed_tracks WHERE session_id IS NOT NULL GROUP BY session_id
       ) AS p ON p.session_id = s.session_id
       WHERE s.intent_id != '' AND s.started_ms >= {fromMs:Int64} AND s.started_ms < {toMs:Int64}
         AND ({client:String} = 'all' OR s.client = {client:String})
         AND ({includeSynthetic:Bool} OR NOT s.is_synthetic)
     )
     GROUP BY intent_id`,
    { ...filterParams(f), fromMs, toMs, keyConversion: keyConversion ?? "" },
  );
  return rows.map((r) => ({
    intentId: r.intent_id,
    sessions: Number(r.sessions),
    successes: Number(r.successes_n),
    flagged: Number(r.flagged_n),
    identified: Number(r.identified),
    converted: Number(r.converted),
  }));
}

/**
 * Per active intent, over labelled sessions passing the filters, with merged intents folded into
 * their targets, sorted by sessions descending. `prevSessions` counts the same-length range just
 * before `f.from`; `trend` is the relative change, or "new" when that range had none. Rates are
 * null when their denominator is 0; `converts` is null without a key conversion.
 */
export async function getIntentStats(f: AnalyticsFilters, keyConversion: string | null): Promise<IntentStat[]> {
  const fromMs = f.from.getTime();
  const toMs = f.to.getTime();
  const [all, current, previous] = await Promise.all([
    listIntents(f.projectId, { includeMerged: true }),
    countByIntent(f, keyConversion, fromMs, toMs),
    countByIntent(f, null, fromMs - (toMs - fromMs), fromMs),
  ]);

  const rows: Counts[] = [
    ...current.map((c) => ({ ...c, prevSessions: 0 })),
    ...previous.map((p) => ({
      intentId: p.intentId,
      sessions: 0,
      prevSessions: p.sessions,
      successes: 0,
      flagged: 0,
      identified: 0,
      converted: 0,
    })),
  ];
  const byId = new Map(all.map((i) => [i.id, i]));
  return foldCounts(all, rows, addCounts)
    .filter((r) => r.sessions > 0 && byId.has(r.intentId))
    .map((r): IntentStat => {
      const intent = byId.get(r.intentId) as Intent;
      return {
        intentId: r.intentId,
        label: intent.label,
        description: intent.description,
        sessions: r.sessions,
        prevSessions: r.prevSessions,
        trend: r.prevSessions === 0 ? "new" : (r.sessions - r.prevSessions) / r.prevSessions,
        success: ratio(r.successes, r.sessions),
        madeUpId: ratio(r.flagged, r.sessions),
        converts: keyConversion === null ? null : ratio(r.converted, r.identified),
      };
    })
    .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label));
}

export type IntentDetail = {
  daily: { day: string; sessions: number }[];
  byClient: { client: ClientKind; sessions: number }[];
  examples: { sessionId: string; goal: string }[];
};

/**
 * Detail for each target intent (merged sources folded in): a daily series covering every UTC day
 * of the range, the client split and the 3 newest example sessions. Three ClickHouse queries in
 * total, grouped by raw intent_id; `all` is the project's intents including merged ones.
 */
export async function getIntentDetails(
  f: AnalyticsFilters,
  all: Intent[],
  targetIds: string[],
): Promise<Map<string, IntentDetail>> {
  const out = new Map<string, IntentDetail>();
  if (targetIds.length === 0) return out;
  const params = { ...filterParams(f), ids: all.map((i) => i.id) };
  const where = `intent_id IN {ids:Array(String)} AND ${sessionFilterSql}`;
  const [dailyRows, clientRows, exampleRows] = await Promise.all([
    run<{ intent_id: string; day: string; sessions: Num }>(
      `WITH ${SESSIONS_CTE}
       SELECT intent_id, toString(toDate(fromUnixTimestamp64Milli(started_ms, 'UTC'))) AS day, count() AS sessions
       FROM sessions WHERE ${where} GROUP BY intent_id, day`,
      params,
    ),
    run<{ intent_id: string; client: ClientKind; sessions: Num }>(
      `WITH ${SESSIONS_CTE}
       SELECT intent_id, client, count() AS sessions FROM sessions WHERE ${where} GROUP BY intent_id, client`,
      params,
    ),
    run<{ intent_id: string; session_id: string; goal: string; started_ms: Num }>(
      `WITH ${SESSIONS_CTE}
       SELECT intent_id, session_id, goal, started_ms FROM (
         SELECT intent_id, session_id, goal, started_ms,
                row_number() OVER (PARTITION BY intent_id ORDER BY started_ms DESC, session_id DESC) AS rn
         FROM sessions WHERE ${where}
       ) WHERE rn <= ${EXAMPLES}`,
      params,
    ),
  ]);

  const target = (id: string) => resolveIntent(all, id);
  const daily = new Map<string, Map<string, number>>();
  const clients = new Map<string, Map<string, number>>();
  const examples = new Map<string, { sessionId: string; goal: string; startedMs: number }[]>();
  const bump = (m: Map<string, Map<string, number>>, id: string, key: string, n: number) => {
    const inner = m.get(id) ?? new Map<string, number>();
    inner.set(key, (inner.get(key) ?? 0) + n);
    m.set(id, inner);
  };
  for (const r of dailyRows) bump(daily, target(r.intent_id), r.day, Number(r.sessions));
  for (const r of clientRows) bump(clients, target(r.intent_id), r.client, Number(r.sessions));
  for (const r of exampleRows) {
    const t = target(r.intent_id);
    examples.set(t, [...(examples.get(t) ?? []), { sessionId: r.session_id, goal: r.goal, startedMs: Number(r.started_ms) }]);
  }

  const days: string[] = [];
  for (let t = Math.floor(f.from.getTime() / DAY_MS) * DAY_MS; t < f.to.getTime(); t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  for (const id of targetIds) {
    out.set(id, {
      daily: days.map((day) => ({ day, sessions: daily.get(id)?.get(day) ?? 0 })),
      byClient: CLIENTS.map((client) => ({ client, sessions: clients.get(id)?.get(client) ?? 0 })),
      examples: (examples.get(id) ?? [])
        .sort((a, b) => b.startedMs - a.startedMs || b.sessionId.localeCompare(a.sessionId))
        .slice(0, EXAMPLES)
        .map(({ sessionId, goal }) => ({ sessionId, goal })),
    });
  }
  return out;
}
