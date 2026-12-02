// Backfill: plans sessions spread over past weeks, so the sample project shows growth and
// retention from day one. Each session runs now; its events are shifted back to the planned start
// (`RunSessionOptions.clockOffsetMs`).
import { newRun, planSession, type ReturningPool, type Rng, type RunState, type SessionPlan } from "./personas.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export const WEEKEND_WEIGHT = 0.7;
/** Relative weekly volume: oldest week 0.5×, newest 1.5×, linear in between. */
export const RAMP_OLDEST = 0.5;
export const RAMP_NEWEST = 1.5;
/** Recurring users in a backfill (`sim_b001`…). */
export const BACKFILL_RECURRING = 150;
export const BACKFILL_HANDLES: string[] = Array.from({ length: BACKFILL_RECURRING }, (_, i) => `sim_b${String(i + 1).padStart(3, "0")}`);
/** A recurring user's pull fades by this factor per week since their first week. */
export const RETURN_DECAY = 0.75;

/** UTC hour weight: nothing before 07:00, peak 17:00–21:00. */
function hourWeight(hour: number): number {
  if (hour < 7) return 0;
  if (hour >= 17 && hour < 21) return 2.5;
  return 1;
}

/** 0-based week of `t` in the window that starts at `start` (the oldest week is 0). */
function weekIndex(t: number, start: number, weeks: number): number {
  return Math.min(weeks - 1, Math.max(0, Math.floor((t - start) / WEEK_MS)));
}

function rampWeight(week: number, weeks: number): number {
  return weeks === 1 ? 1 : RAMP_OLDEST + ((RAMP_NEWEST - RAMP_OLDEST) * week) / (weeks - 1);
}

/**
 * `n` session start times, ascending, in `[now − weeks×7d, now − 1h]`. Each UTC hour of the window
 * is weighted by weekday (weekend 0.7), hour of day (07:00–23:59, peak 17:00–21:00) and a linear
 * weekly ramp (0.5× oldest week → 1.5× newest).
 */
export function planBackfillTimes(rng: Rng, n: number, weeks: number, now: Date): Date[] {
  if (!Number.isInteger(n) || n < 0) throw new RangeError("n must be a non-negative integer");
  if (!Number.isInteger(weeks) || weeks < 1) throw new RangeError("weeks must be a positive integer");
  const start = now.getTime() - weeks * WEEK_MS;
  const end = now.getTime() - HOUR_MS;

  const slots: Array<{ from: number; len: number }> = [];
  const cumulative: number[] = [];
  let total = 0;
  for (let h = Math.floor(start / HOUR_MS) * HOUR_MS; h < end; h += HOUR_MS) {
    const from = Math.max(h, start);
    const len = Math.min(h + HOUR_MS, end) - from;
    if (len <= 0) continue;
    const d = new Date(h);
    const day = d.getUTCDay();
    const w =
      (day === 0 || day === 6 ? WEEKEND_WEIGHT : 1) *
      hourWeight(d.getUTCHours()) *
      rampWeight(weekIndex(from, start, weeks), weeks) *
      (len / HOUR_MS);
    if (w <= 0) continue;
    total += w;
    slots.push({ from, len });
    cumulative.push(total);
  }

  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rng() * total;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! > r) hi = mid;
      else lo = mid + 1;
    }
    const slot = slots[lo]!;
    times.push(slot.from + rng() * slot.len);
  }
  return times.sort((a, b) => a - b).map((t) => new Date(t));
}

/**
 * The backfill's returning-user pool for one week. Handle `k` first appears in week `k mod weeks`;
 * a pick in week `w` chooses among handles whose first week ≤ `w`, weighted `0.75^(w − firstWeek)`,
 * skipping handles already used in `run` (one RunState per simulated UTC day). A handle's first
 * session is a new user, later ones are returning; `seen` carries that across the whole backfill.
 */
export function backfillPool(week: number, weeks: number, seen: Set<string>): ReturningPool {
  return (rng, run) => {
    const eligible: Array<{ k: number; weight: number }> = [];
    let total = 0;
    for (let k = 0; k < BACKFILL_HANDLES.length; k++) {
      const first = k % weeks;
      if (first > week || run.usedReturning.has(BACKFILL_HANDLES[k]!)) continue;
      const weight = RETURN_DECAY ** (week - first);
      eligible.push({ k, weight });
      total += weight;
    }
    if (eligible.length === 0) return null;
    let r = rng() * total;
    let chosen = eligible[eligible.length - 1]!;
    for (const e of eligible) {
      r -= e.weight;
      if (r < 0) {
        chosen = e;
        break;
      }
    }
    const handle = BACKFILL_HANDLES[chosen.k]!;
    run.usedReturning.add(handle);
    const returning = seen.has(handle);
    seen.add(handle);
    return { handle, personaIndex: chosen.k, returning };
  };
}

/**
 * Plans the backfill's `n` sessions in start order: each call returns the next session's plan and
 * planned start. Throws once all `n` are planned.
 */
export function createBackfillPlanner(rng: Rng, n: number, weeks: number, now: Date): () => { plan: SessionPlan; at: Date } {
  const times = planBackfillTimes(rng, n, weeks, now);
  const start = now.getTime() - weeks * WEEK_MS;
  const seen = new Set<string>();
  let i = 0;
  let day = "";
  let run: RunState = newRun();
  return () => {
    const at = times[i++];
    if (!at) throw new Error(`backfill planner: all ${n} sessions are planned`);
    const d = at.toISOString().slice(0, 10);
    if (d !== day) {
      day = d;
      run = newRun();
    }
    const plan = planSession(rng, run, backfillPool(weekIndex(at.getTime(), start, weeks), weeks, seen));
    return { plan, at };
  };
}

/** The UTC Monday (YYYY-MM-DD) of the week containing `d`, like ClickHouse's `toMonday`. */
export function utcMonday(d: Date): string {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}
