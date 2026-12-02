import type { ClientKind } from "@tributary/schema";
import { getConversions } from "../analytics/conversions";
import type { AnalyticsFilters } from "../analytics/filters";
import { runFunnel } from "../analytics/funnels";
import { getIntentStats } from "../analytics/intents";
import { getDefaultFunnel } from "../funnels-store";
import { getKeyConversion } from "../key-conversion";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { MIN_USERS } from "./rank";
import { insightWindows } from "./window";

export type ClientRate = { client: ClientKind; rate: number; converted: number; users: number };

/**
 * A week-over-week change worth a Briefing card. Each carries only the numbers a card may cite
 * (signed changes precomputed: `changePct` relative, `pointsChange` in percentage points) plus
 * `score` (absolute change × volume; rates count in points). Ids are for links only.
 */
export type Candidate =
  | {
      kind: "intent_growth";
      intentId: string;
      label: string;
      sessions: number;
      prevSessions: number;
      changePct: number;
      score: number;
    }
  | { kind: "new_intent"; intentId: string; label: string; sessions: number; score: number }
  | {
      kind: "funnel_dropoff";
      funnelId: string;
      funnel: string;
      step: string;
      unit: "sessions" | "users";
      prevRate: number;
      curRate: number;
      pointsChange: number;
      /** Units that reached the step before but not this one, with an errored or flagged call. */
      flaggedOrErrored: number;
      /** Units reaching the step before, current window. */
      sessions: number;
      score: number;
    }
  | {
      kind: "client_difference";
      metric: "conversion";
      event: string;
      leader: ClientRate;
      trailer: ClientRate;
      pointsChange: number;
      score: number;
    }
  | {
      kind: "client_difference";
      metric: "sessions";
      client: ClientKind;
      sessions: number;
      prevSessions: number;
      /** Null when the client had no sessions in the previous window. */
      changePct: number | null;
      score: number;
    };

const CLIENTS: ClientKind[] = ["chatgpt", "claude", "other"];
/** Volume a sessions-per-client candidate needs before it can win the "largest change" pick. */
const MIN_CLIENT_SESSIONS = 10;

const pct = (cur: number, prev: number) => Math.round(((cur - prev) / prev) * 100);
const points = (cur: number, prev: number) => Math.round((cur - prev) * 1000) / 10;

type ClientSessions = { client: ClientKind; sessions: number; prevSessions: number };

/** Sessions per client in each window (synthetic only when included, all clients). */
async function sessionsByClient(
  projectId: string,
  includeSynthetic: boolean,
  w: ReturnType<typeof insightWindows>,
): Promise<ClientSessions[]> {
  const rows = await run<{ client: string; cur: string | number; prev: string | number }>(
    `WITH ${SESSIONS_CTE}
     SELECT client,
            countIf(started_ms >= {curFrom:Int64}) AS cur,
            countIf(started_ms < {curFrom:Int64}) AS prev
     FROM sessions
     WHERE started_ms >= {prevFrom:Int64} AND started_ms < {curTo:Int64}
       AND ({includeSynthetic:Bool} OR NOT is_synthetic)
     GROUP BY client`,
    {
      projectId,
      includeSynthetic,
      prevFrom: w.previous.from.getTime(),
      curFrom: w.current.from.getTime(),
      curTo: w.current.to.getTime(),
    },
  );
  return CLIENTS.map((client) => {
    const r = rows.find((x) => x.client === client);
    return { client, sessions: Number(r?.cur ?? 0), prevSessions: Number(r?.prev ?? 0) };
  });
}

function intentCandidates(stats: Awaited<ReturnType<typeof getIntentStats>>): Candidate[] {
  return stats.flatMap((s): Candidate[] => {
    if (s.trend === "new") {
      return [{ kind: "new_intent", intentId: s.intentId, label: s.label, sessions: s.sessions, score: s.sessions * s.sessions }];
    }
    if (s.sessions === s.prevSessions) return [];
    return [
      {
        kind: "intent_growth",
        intentId: s.intentId,
        label: s.label,
        sessions: s.sessions,
        prevSessions: s.prevSessions,
        changePct: pct(s.sessions, s.prevSessions),
        score: Math.abs(s.sessions - s.prevSessions) * Math.max(s.sessions, s.prevSessions),
      },
    ];
  });
}

async function funnelCandidates(projectId: string, cur: AnalyticsFilters, prev: AnalyticsFilters): Promise<Candidate[]> {
  const funnel = await getDefaultFunnel(projectId);
  if (!funnel) return [];
  const [now, before] = await Promise.all([runFunnel(cur, funnel), runFunnel(prev, funnel)]);
  return now.steps.flatMap((step, i): Candidate[] => {
    const curRate = step.fromPrev;
    const prevRate = before.steps[i]!.fromPrev;
    if (i === 0 || curRate === null || prevRate === null || curRate === prevRate) return [];
    const pointsChange = points(curRate, prevRate);
    const sessions = now.steps[i - 1]!.count;
    return [
      {
        kind: "funnel_dropoff",
        funnelId: funnel.id,
        funnel: funnel.name,
        step: step.label,
        unit: funnel.windowKind === "user" ? "users" : "sessions",
        prevRate,
        curRate,
        pointsChange,
        flaggedOrErrored: now.droppedWithIssues[i]!,
        sessions,
        score: Math.abs(pointsChange) * sessions,
      },
    ];
  });
}

/**
 * Key-conversion rate (converting users ÷ identified active users, both per client) of the two
 * clients with the most identified users in the current window; none unless both have MIN_USERS.
 */
async function conversionCandidate(event: string, cur: AnalyticsFilters): Promise<Candidate[]> {
  const rates = await Promise.all(
    CLIENTS.map(async (client): Promise<ClientRate> => {
      const c = await getConversions({ ...cur, client });
      const converted = c.events.find((e) => e.name === event)?.users ?? 0;
      const users = c.identifiedActive;
      return { client, rate: users > 0 ? converted / users : 0, converted, users };
    }),
  );
  const [a, b] = rates.filter((r) => r.users > 0).sort((x, y) => y.users - x.users);
  if (!a || !b || b.users < MIN_USERS || a.rate === b.rate) return [];
  const [leader, trailer] = a.rate > b.rate ? [a, b] : [b, a];
  const pointsChange = points(leader.rate, trailer.rate);
  return [
    {
      kind: "client_difference",
      metric: "conversion",
      event,
      leader,
      trailer,
      pointsChange,
      score: pointsChange * Math.min(leader.users, trailer.users),
    },
  ];
}

/** Without a key conversion: the client whose session count changed most (relative), among those with volume. */
function sessionsCandidate(byClient: ClientSessions[]): Candidate[] {
  const rel = (c: ClientSessions) =>
    c.prevSessions > 0 ? Math.abs(c.sessions - c.prevSessions) / c.prevSessions : c.sessions > 0 ? Infinity : 0;
  const busy = byClient.filter((c) => Math.max(c.sessions, c.prevSessions) >= MIN_CLIENT_SESSIONS);
  const pick = (busy.length > 0 ? busy : byClient).filter((c) => rel(c) > 0).sort((x, y) => rel(y) - rel(x))[0];
  if (!pick) return [];
  return [
    {
      kind: "client_difference",
      metric: "sessions",
      client: pick.client,
      sessions: pick.sessions,
      prevSessions: pick.prevSessions,
      changePct: pick.prevSessions > 0 ? pct(pick.sessions, pick.prevSessions) : null,
      score: Math.abs(pick.sessions - pick.prevSessions) * Math.max(pick.sessions, pick.prevSessions),
    },
  ];
}

/**
 * Every candidate for the Briefing over the insight windows (all clients), unranked, plus each
 * window's total session count. No thresholds here: `rankCandidates` applies them.
 */
export async function computeCandidates(
  projectId: string,
  includeSynthetic = true,
  now: Date = new Date(),
): Promise<{ candidates: Candidate[]; currentSessions: number; previousSessions: number }> {
  const w = insightWindows(now);
  const base = { projectId, client: "all" as const, includeSynthetic };
  const cur: AnalyticsFilters = { ...base, ...w.current };
  const prev: AnalyticsFilters = { ...base, ...w.previous };

  const [byClient, stats, funnel, key] = await Promise.all([
    sessionsByClient(projectId, includeSynthetic, w),
    getIntentStats(cur, null),
    funnelCandidates(projectId, cur, prev),
    getKeyConversion(projectId),
  ]);
  // Sessions per client when there is no key conversion or too few identified users to compare.
  const conversion = key.name ? await conversionCandidate(key.name, cur) : [];
  const client = conversion.length > 0 ? conversion : sessionsCandidate(byClient);

  return {
    candidates: [...intentCandidates(stats), ...funnel, ...client],
    currentSessions: byClient.reduce((n, c) => n + c.sessions, 0),
    previousSessions: byClient.reduce((n, c) => n + c.prevSessions, 0),
  };
}
