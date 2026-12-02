import { describe, expect, it } from "vitest";
import type { Candidate } from "./candidates";
import { allowedNumbers, findInventedNumbers } from "./numbers";
import { briefingInput, templateCard, templateHeadline } from "./templates";

describe("findInventedNumbers", () => {
  it("findInventedNumbers allows 48% from 0.48, '1 in 4' from 0.25, and rejects 37 not in the input", () => {
    const input = { rate: 0.48, other: 0.25, sessions: 1234 };
    expect(findInventedNumbers("Conversion is 48% (48.0% exactly, 48 of every 100)", { rate: 0.48, n: 100 })).toEqual([]);
    expect(findInventedNumbers("About 1 in 4 users came back.", input)).toEqual([]);
    expect(findInventedNumbers("We saw 1,234 sessions in the last 7 days vs the 14-day mark.", input)).toEqual([]);
    expect(findInventedNumbers("Sessions rose 37% to 1,234.", input)).toEqual(["37%"]);
    expect(findInventedNumbers("About 3 in 4 users came back.", input)).toEqual(["3 in 4"]);
  });

  it("rejects a fraction matching no input rate even when both its numbers are in the input", () => {
    expect(findInventedNumbers("3 in 4 users came back", { converted: 3, steps: 4, rate: 0.5 })).toEqual(["3 in 4"]);
    expect(findInventedNumbers("2 in 4 users came back", { converted: 3, steps: 4, rate: 0.5 })).toEqual([]);
  });

  it("ignores digits inside words and ids, and allows numbers quoted from input strings", () => {
    const input = { label: "Top 10 picks", id: "int_abc1" };
    expect(findInventedNumbers("Q3 planning for int_abc2 and v2", input)).toEqual([]);
    expect(findInventedNumbers("Top 10 picks grew; 11 did not", input)).toEqual(["11"]);
  });

  it("allows rounding, absolute values and the 7 and 14 day constants", () => {
    const allowed = allowedNumbers({ rate: 0.4666, change: -25, n: 12.4 });
    for (const n of ["47", "46.7", "25", "12", "12.4", "7", "14", "0.47"]) expect(allowed.has(n)).toBe(true);
    expect(allowed.has("1 in 2")).toBe(true);
    expect(allowed.has("26")).toBe(false);
  });
});

describe("templates", () => {
  const candidates: Candidate[] = [
    { kind: "intent_growth", intentId: "int_a", label: "Plan a trip", sessions: 31, prevSessions: 20, changePct: 55, score: 341 },
    { kind: "intent_growth", intentId: "int_b", label: "Check prices", sessions: 12, prevSessions: 25, changePct: -52, score: 325 },
    { kind: "new_intent", intentId: "int_c", label: "Book a trip", sessions: 14, score: 196 },
    {
      kind: "funnel_dropoff",
      funnelId: "fnl_1",
      funnel: "Main",
      step: "book",
      unit: "sessions",
      prevRate: 0.8333,
      curRate: 0.4667,
      pointsChange: -36.7,
      flaggedOrErrored: 4,
      sessions: 30,
      score: 1101,
    },
    {
      kind: "client_difference",
      metric: "conversion",
      event: "signed_up",
      leader: { client: "chatgpt", rate: 0.6, converted: 6, users: 10 },
      trailer: { client: "claude", rate: 0.2, converted: 2, users: 10 },
      pointsChange: 40,
      score: 400,
    },
    { kind: "client_difference", metric: "sessions", client: "other", sessions: 15, prevSessions: 0, changePct: null, score: 225 },
    { kind: "client_difference", metric: "sessions", client: "claude", sessions: 18, prevSessions: 30, changePct: -40, score: 360 },
  ];

  it("template cards and headlines pass findInventedNumbers themselves", () => {
    const input = briefingInput(candidates, 1234, 1100);
    for (const c of candidates) {
      const { title, body } = templateCard(c);
      expect(findInventedNumbers(`${title} ${body}`, input), body).toEqual([]);
    }
    for (const [cur, prev] of [
      [1234, 1100],
      [100, 100],
      [5, 50],
    ]) {
      const headline = templateHeadline(candidates, cur, prev);
      expect(findInventedNumbers(headline, briefingInput(candidates, cur, prev)), headline).toEqual([]);
    }
    expect(templateHeadline([], 1234, 1100)).toMatch(/no big changes/);
    expect(templateHeadline(candidates, 5, 50)).toMatch(/two weeks of activity/);
  });
});
