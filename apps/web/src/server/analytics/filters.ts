import { type ClientKind, ClientKindSchema } from "@tributary/schema";
import { z } from "zod";
import { expandIntent, resolveIntent } from "../intents/merge";
import type { Intent } from "../intents/store";

export type AnalyticsFilters = {
  projectId: string;
  from: Date;
  to: Date;
  client: ClientKind | "all";
  includeSynthetic: boolean;
  /** Only sessions labelled with one of these intents; empty or absent = no intent filter. */
  intentIds?: string[];
};

const DAY_MS = 86_400_000;

const schema = z.object({
  days: z.enum(["7", "30", "90"]).catch("30"),
  client: z.union([z.literal("all"), ClientKindSchema]).catch("all"),
  synthetic: z.enum(["0", "1"]).catch("1"),
});

/**
 * Reads the global filter URL params (`days`, `client`, `synthetic`), falling back to defaults on
 * anything unexpected. The range is the last `days` UTC days including today: from midnight UTC
 * `days - 1` days ago up to `now`.
 */
export function parseFilters(
  projectId: string,
  raw: Record<string, string | string[] | undefined>,
  now: Date = new Date(),
): AnalyticsFilters & { days: 7 | 30 | 90; intent?: string } {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const r = schema.parse({ days: first(raw.days), client: first(raw.client), synthetic: first(raw.synthetic) });
  const intent = first(raw.intent)?.trim();
  const days = Number(r.days) as 7 | 30 | 90;
  const todayStart = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return {
    projectId,
    days,
    client: r.client,
    includeSynthetic: r.synthetic === "1",
    from: new Date(todayStart - (days - 1) * DAY_MS),
    to: now,
    ...(intent && { intent }),
  };
}

/**
 * Adds `intentIds` for the raw `intent` param: the id it finally resolves to (so a bookmarked,
 * since-merged intent still works) plus everything merged into it. An unknown id filters to
 * itself and matches no sessions.
 */
export function withIntent<F extends AnalyticsFilters & { intent?: string }>(f: F, intents: Intent[]): F {
  if (!f.intent) return { ...f, intentIds: [] };
  return { ...f, intentIds: expandIntent(intents, resolveIntent(intents, f.intent)) };
}

/** Client and synthetic conditions over rows of the `sessions` CTE, ignoring the date range. */
export const sessionScopeSql = `({client:String} = 'all' OR client = {client:String})
  AND ({includeSynthetic:Bool} OR NOT is_synthetic)
  AND (empty({intentIds:Array(String)}) OR intent_id IN {intentIds:Array(String)})`;

/**
 * Condition (without the WHERE keyword) over rows of the `sessions` CTE: started in
 * [from, to), on the filtered client, synthetic only when included. Uses the parameters from
 * `filterParams`.
 */
export const sessionFilterSql = `started_ms >= {fromMs:Int64} AND started_ms < {toMs:Int64}
  AND ${sessionScopeSql}`;

export function filterParams(f: AnalyticsFilters): Record<string, unknown> {
  return {
    projectId: f.projectId,
    fromMs: f.from.getTime(),
    toMs: f.to.getTime(),
    client: f.client,
    includeSynthetic: f.includeSynthetic,
    intentIds: f.intentIds ?? [],
  };
}

export type SessionExtras = { flag?: "any" | "unknown_tool" | "fabricated"; actor?: string; tool?: string; anon?: boolean };

/** Optional Sessions/Users URL params: `flag`, `actor`, `tool`, `anon=1`. Unexpected values are dropped. */
export function parseSessionExtras(raw: Record<string, string | string[] | undefined>): SessionExtras {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const flag = z.enum(["any", "unknown_tool", "fabricated"]).safeParse(first(raw.flag));
  const actor = first(raw.actor);
  const tool = first(raw.tool);
  return {
    ...(flag.success && { flag: flag.data }),
    ...(actor && { actor }),
    ...(tool && { tool }),
    ...(first(raw.anon) === "1" && { anon: true }),
  };
}
