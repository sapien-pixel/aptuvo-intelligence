import type { ClientKind } from "@tributary/schema";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { type AnalyticsFilters, filterParams, sessionFilterSql, sessionScopeSql } from "./filters";

export type Overview = {
  users: number;
  sessions: number;
  returningUsers: number;
  medianSessionMs: number | null;
  errorRate: number | null;
  failureRate: number | null;
  daily: { day: string; sessions: number; users: number; failed: number }[];
  byClient: { client: ClientKind; sessions: number }[];
  /** `known` counts only calls the server recognised (not flagged unknown-tool); `errorRate` null if none. */
  topTools: { tool: string; calls: number; errorRate: number; p50Ms: number; p95Ms: number; flaggedRate: number; known: { calls: number; errorRate: number | null } }[];
};

const CLIENTS: ClientKind[] = ["chatgpt", "claude", "other"];
const DAY_MS = 86_400_000;
const TOP_TOOLS = 10;

type Num = string | number;

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);
const sessionDay = "toDate(fromUnixTimestamp64Milli(started_ms, 'UTC'))";

/**
 * The CTE `filtered` holds the sessions passing the filters. A returning user is an identified
 * user with sessions on two or more distinct UTC days, at least one of them in the range and an
 * earlier one at any time (client and synthetic filters apply to both).
 */
const WITH = `WITH ${SESSIONS_CTE},
filtered AS (SELECT * FROM sessions WHERE ${sessionFilterSql}),
returning AS (
  SELECT user_id FROM sessions
  WHERE user_id IS NOT NULL AND started_ms < {toMs:Int64} AND ${sessionScopeSql}
  GROUP BY user_id
  HAVING countIf(started_ms >= {fromMs:Int64}) > 0
     AND maxIf(${sessionDay}, started_ms >= {fromMs:Int64}) > min(${sessionDay})
)`;

export async function getOverview(f: AnalyticsFilters): Promise<Overview> {
  const params = filterParams(f);
  const [summaryRows, dailyRows, toolRows] = await Promise.all([
    run<{
      users: Num;
      sessions: Num;
      returning_users: Num;
      median_ms: number | null;
      tool_calls: Num;
      errors: Num;
      flagged_sessions: Num;
      chatgpt: Num;
      claude: Num;
      other: Num;
    }>(
      `${WITH}
       SELECT uniqExact(actor) AS users,
              count() AS sessions,
              (SELECT count() FROM returning) AS returning_users,
              quantileExactInclusive(0.5)(ended_ms - started_ms) AS median_ms,
              sum(tool_calls) AS tool_calls,
              sum(errors) AS errors,
              countIf(flagged) AS flagged_sessions,
              countIf(client = 'chatgpt') AS chatgpt,
              countIf(client = 'claude') AS claude,
              countIf(client = 'other') AS other
       FROM filtered`,
      params,
    ),
    run<{ day: string; sessions: Num; users: Num; failed: Num }>(
      `${WITH}
       SELECT toString(${sessionDay}) AS day, count() AS sessions, uniqExact(actor) AS users,
              countIf(flagged) AS failed
       FROM filtered GROUP BY day`,
      params,
    ),
    run<{ tool: string; calls: Num; errors: Num; flagged: Num; known_calls: Num; known_errors: Num; q: number[] }>(
      `${WITH}
       SELECT tool_name AS tool, count() AS calls, countIf(is_error) AS errors,
              countIf(unknown_tool OR suspect_fabricated_id) AS flagged,
              countIf(NOT unknown_tool) AS known_calls,
              countIf(is_error AND NOT unknown_tool) AS known_errors,
              quantilesExactInclusive(0.5, 0.95)(duration_ms) AS q
       FROM sessionized
       WHERE type = 'tool_call' AND session_id IN (SELECT session_id FROM filtered)
       GROUP BY tool
       ORDER BY calls DESC, tool
       LIMIT ${TOP_TOOLS}`,
      params,
    ),
  ]);

  const s = summaryRows[0];
  const sessions = Number(s?.sessions ?? 0);
  const toolCalls = Number(s?.tool_calls ?? 0);

  const byDay = new Map(dailyRows.map((r) => [r.day, r]));
  const daily: Overview["daily"] = [];
  const lastDay = Math.floor((f.to.getTime() - 1) / DAY_MS);
  for (let d = Math.floor(f.from.getTime() / DAY_MS); d <= lastDay; d++) {
    const day = new Date(d * DAY_MS).toISOString().slice(0, 10);
    const r = byDay.get(day);
    daily.push({ day, sessions: Number(r?.sessions ?? 0), users: Number(r?.users ?? 0), failed: Number(r?.failed ?? 0) });
  }

  return {
    users: Number(s?.users ?? 0),
    sessions,
    returningUsers: Number(s?.returning_users ?? 0),
    medianSessionMs: sessions > 0 ? Math.round(Number(s.median_ms)) : null,
    errorRate: ratio(Number(s?.errors ?? 0), toolCalls),
    failureRate: ratio(Number(s?.flagged_sessions ?? 0), sessions),
    daily,
    byClient: CLIENTS.map((client) => ({ client, sessions: Number(s?.[client] ?? 0) })),
    topTools: toolRows.map((r) => {
      const calls = Number(r.calls);
      return {
        tool: r.tool,
        calls,
        errorRate: Number(r.errors) / calls,
        p50Ms: Math.round(Number(r.q[0])),
        p95Ms: Math.round(Number(r.q[1])),
        flaggedRate: Number(r.flagged) / calls,
        known: { calls: Number(r.known_calls), errorRate: ratio(Number(r.known_errors), Number(r.known_calls)) },
      };
    }),
  };
}
