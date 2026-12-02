import { describe, expect, it } from "vitest";
import { GOALS, TRIGGER_GOALS, TRIGGER_SHARE, PERSONAS, RECURRING_HANDLES, RECURRING_USER_IDS, createRng, newRun, planSession, userIdForHandle } from "./personas.js";

describe("personas", () => {
  it("has >= 12 personas and the 8 sample goals", () => {
    expect(PERSONAS.length).toBeGreaterThanOrEqual(12);
    for (const p of PERSONAS) {
      expect(p.name).toBeTruthy();
      expect(p.style).toBeTruthy();
      expect(p.budget).toBeTruthy();
      expect(p.partySize).toBeGreaterThanOrEqual(1);
      expect(p.homeCity).toBeTruthy();
    }
    expect(GOALS.map((g) => g.label)).toEqual([
      "Plan a weekend trip",
      "Find cheap flights",
      "Compare hotels near a venue",
      "Build a group itinerary",
      "Check visa requirements",
      "Find restaurants",
      "Rebook a cancelled flight",
      "Make a packing list",
    ]);
    for (const g of GOALS) expect(g.request(PERSONAS[0]!).length).toBeGreaterThan(10);
  });

  it("has a pool of 25 recurring user ids derived from <handle>@example.test", () => {
    expect(RECURRING_HANDLES).toHaveLength(25);
    expect(new Set(RECURRING_USER_IDS).size).toBe(25);
    expect(RECURRING_USER_IDS[0]).toBe(userIdForHandle(RECURRING_HANDLES[0]!));
  });

  it("the seeded PRNG is deterministic", () => {
    const a = createRng(42);
    const b = createRng(42);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
  });

  it("plans ~60/40 chatgpt/claude, ~70% identified, ~60% of identified returning", () => {
    const rng = createRng(7);
    const plans = Array.from({ length: 1000 }, () => planSession(rng));
    const pct = (n: number, d: number) => (100 * n) / d;
    expect(Math.abs(pct(plans.filter((p) => p.client === "chatgpt").length, 1000) - 60)).toBeLessThan(5);
    const identified = plans.filter((p) => p.handle !== null);
    expect(Math.abs(pct(identified.length, 1000) - 70)).toBeLessThan(5);
    expect(Math.abs(pct(identified.filter((p) => p.returning).length, identified.length) - 60)).toBeLessThan(5);
    for (const p of identified) expect(p.userId).toBe(userIdForHandle(p.handle!));
  });

  it.each([15, 200])("never repeats a returning handle within one %i-session run", (n) => {
    for (const seed of [1, 2, 3, 7, 42]) {
      const rng = createRng(seed);
      const run = newRun();
      const plans = Array.from({ length: n }, () => planSession(rng, run));
      const returning = plans.filter((p) => p.returning).map((p) => p.handle!);
      expect(new Set(returning).size).toBe(returning.length);
      expect(returning.length).toBeLessThanOrEqual(RECURRING_HANDLES.length);
      for (const h of returning) expect(RECURRING_HANDLES).toContain(h);
      // Once the pool runs dry, identified sessions fall back to new users (still ~70% identified).
      const identified = plans.filter((p) => p.handle !== null);
      for (const p of identified) expect(p.userId).toBe(userIdForHandle(p.handle!));
      if (n === 200) {
        expect(returning.length).toBe(RECURRING_HANDLES.length);
        expect(Math.abs((100 * identified.length) / n - 70)).toBeLessThan(10);
      }
    }
  });

  it("has at least 3 trigger goals of each kind, kept out of the regular goals", () => {
    expect(TRIGGER_SHARE).toBe(0.15);
    for (const kind of ["remembered_id", "unsupported_ask"] as const) {
      expect(TRIGGER_GOALS.filter((g) => g.trigger === kind).length).toBeGreaterThanOrEqual(3);
    }
    for (const g of TRIGGER_GOALS) expect(g.request(PERSONAS[0]!).length).toBeGreaterThan(10);
    expect(GOALS.some((g) => g.trigger)).toBe(false);
  });

  it("planSession picks trigger goals at ~15% over 2,000 seeded draws (±3 pts)", () => {
    const rng = createRng(11);
    const plans = Array.from({ length: 2000 }, () => planSession(rng));
    const share = (100 * plans.filter((p) => p.goal.trigger).length) / 2000;
    expect(Math.abs(share - 15)).toBeLessThan(3);
    for (const p of plans) expect(p.goal.trigger ? TRIGGER_GOALS : GOALS).toContain(p.goal);
  });
});
