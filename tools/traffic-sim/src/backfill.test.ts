import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKFILL_HANDLES, BACKFILL_RECURRING, createBackfillPlanner, planBackfillTimes } from "./backfill.js";
import { runSimulation } from "./cli.js";
import { DEFAULT_SIM_MODEL } from "./config.js";
import { createFakeClaude } from "./fake-claude.js";
import { createRng } from "./personas.js";
import { fakeFetch } from "./test-helpers.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
// A Monday, 01:00 UTC: a 4-week window then covers exactly four UTC Monday-weeks.
const NOW = new Date("2026-11-30T01:00:00Z");

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const utcMonday = (d: Date) => {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return utcDay(day);
};

describe("planBackfillTimes", () => {
  it("planBackfillTimes: n times, ascending, within the window, newest week ≈3× oldest (±30%)", () => {
    const weeks = 12;
    const times = planBackfillTimes(createRng(5), 2000, weeks, NOW);
    expect(times).toHaveLength(2000);
    const start = NOW.getTime() - weeks * WEEK;
    for (let i = 0; i < times.length; i++) {
      const t = times[i]!.getTime();
      expect(t).toBeGreaterThanOrEqual(start);
      expect(t).toBeLessThanOrEqual(NOW.getTime() - HOUR);
      if (i > 0) expect(t).toBeGreaterThanOrEqual(times[i - 1]!.getTime());
      const hour = times[i]!.getUTCHours();
      expect(hour).toBeGreaterThanOrEqual(7);
    }
    const perWeek = Array.from({ length: weeks }, () => 0);
    for (const t of times) perWeek[Math.min(weeks - 1, Math.floor((t.getTime() - start) / WEEK))]!++;
    const ratio = perWeek[weeks - 1]! / perWeek[0]!;
    expect(ratio).toBeGreaterThan(3 * 0.7);
    expect(ratio).toBeLessThan(3 * 1.3);
    // Evening peak: 17:00–21:00 has more sessions per hour than the rest of the day.
    const evening = times.filter((t) => t.getUTCHours() >= 17 && t.getUTCHours() < 21).length / 4;
    const rest = times.filter((t) => t.getUTCHours() < 17 || t.getUTCHours() >= 21).length / 13;
    expect(evening).toBeGreaterThan(rest * 1.5);
  });

  it("weekend days get fewer sessions than weekdays over 2,000 draws", () => {
    const times = planBackfillTimes(createRng(9), 2000, 12, NOW);
    const weekend = times.filter((t) => t.getUTCDay() === 0 || t.getUTCDay() === 6).length / 2;
    const weekday = times.filter((t) => t.getUTCDay() !== 0 && t.getUTCDay() !== 6).length / 5;
    expect(weekend).toBeLessThan(weekday * 0.85);
    expect(weekend).toBeGreaterThan(weekday * 0.55);
  });
});

describe("backfill returning-user pool", () => {
  it("returning picks only handles whose first week ≤ current week; no handle twice per day", () => {
    expect(BACKFILL_RECURRING).toBe(150);
    expect(BACKFILL_HANDLES).toHaveLength(150);
    expect(BACKFILL_HANDLES[0]).toBe("sim_b001");
    expect(BACKFILL_HANDLES[149]).toBe("sim_b150");

    const weeks = 12;
    const n = 2000;
    const next = createBackfillPlanner(createRng(3), n, weeks, NOW);
    const start = NOW.getTime() - weeks * WEEK;
    const seen = new Set<string>();
    const perDay = new Map<string, Set<string>>();
    let returning = 0;
    for (let i = 0; i < n; i++) {
      const { plan, at } = next();
      const k = plan.handle ? BACKFILL_HANDLES.indexOf(plan.handle) : -1;
      if (k < 0) {
        expect(plan.returning).toBe(false);
        continue;
      }
      const week = Math.min(weeks - 1, Math.floor((at.getTime() - start) / WEEK));
      expect(k % weeks).toBeLessThanOrEqual(week);
      // A handle's first session is a new user; later ones are returning.
      expect(plan.returning).toBe(seen.has(plan.handle!));
      if (plan.returning) returning++;
      seen.add(plan.handle!);
      const day = perDay.get(utcDay(at)) ?? new Set<string>();
      expect(day.has(plan.handle!)).toBe(false);
      day.add(plan.handle!);
      perDay.set(utcDay(at), day);
    }
    expect(returning).toBeGreaterThan(200);
    expect(seen.size).toBeGreaterThan(100);
    expect(() => next()).toThrow();
  });
});

describe("backfill simulation", () => {
  // The test clock runs a day after NOW, so the window always lies in the past whatever today's date.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(NOW.getTime() + DAY));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("backfill with fake Claude: 30 sessions over 4 weeks, events spread across 4 Mondays", async () => {
    const f = fakeFetch();
    const s = await runSimulation({
      model: DEFAULT_SIM_MODEL,
      endpoint: "http://tributary.test",
      key: "trib_pk_test",
      sessions: 30,
      maxTokens: 1e12,
      seed: 21,
      claude: createFakeClaude(),
      fetch: f.fetch,
      dryRun: false,
      log: () => {},
      backfill: { weeks: 4, now: NOW },
    });
    expect(s.sessionsRun).toBe(30);
    expect(f.events.filter((e) => e.type === "session_start")).toHaveLength(30);
    expect(f.events.every((e) => e.is_synthetic === true)).toBe(true);
    const ts = f.events.map((e) => new Date(e.timestamp as string));
    // Sessions take real seconds, so events may run slightly past their planned start.
    for (const t of ts) {
      expect(t.getTime()).toBeGreaterThanOrEqual(NOW.getTime() - 4 * WEEK);
      expect(t.getTime()).toBeLessThan(NOW.getTime());
    }
    expect(new Set(ts.map(utcMonday)).size).toBe(4);
    expect(s.sessionsPerWeek?.map(([w]) => w)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
    expect(s.sessionsPerWeek?.reduce((a, [, c]) => a + c, 0)).toBe(30);
  }, 60_000);

  it("a run cut short by --max-tokens thins evenly across all weeks instead of dropping the newest", async () => {
    const lines: string[] = [];
    const s = await runSimulation({
      model: DEFAULT_SIM_MODEL,
      endpoint: "http://tributary.test",
      key: "trib_pk_test",
      sessions: 40,
      maxTokens: 60_000,
      seed: 21,
      claude: createFakeClaude(),
      fetch: fakeFetch().fetch,
      dryRun: false,
      log: (l) => lines.push(l),
      backfill: { weeks: 4, now: NOW },
    });
    expect(s.stoppedByBudget).toBe(true);
    expect(s.sessionsRun).toBeLessThan(40);
    expect(s.sessionsPerWeek?.map(([w]) => w)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
    // Sessions run in a shuffled order, not by planned start.
    const starts = lines.map((l) => l.match(/@(\S+)/)?.[1]).filter(Boolean) as string[];
    expect(starts).not.toEqual([...starts].sort());
  }, 60_000);
});
