import { describe, expect, it } from "vitest";
import type { Candidate } from "./candidates";
import { rankCandidates } from "./rank";

const growth = (label: string, sessions: number, prevSessions: number, score: number): Candidate => ({
  kind: "intent_growth",
  intentId: `int_${label}`,
  label,
  sessions,
  prevSessions,
  changePct: Math.round(((sessions - prevSessions) / prevSessions) * 100),
  score,
});

const dropoff = (sessions: number, prevRate: number, curRate: number, score: number): Candidate => ({
  kind: "funnel_dropoff",
  funnelId: "fnl_1",
  funnel: "Main",
  step: "book",
  unit: "sessions",
  prevRate,
  curRate,
  pointsChange: Math.round((curRate - prevRate) * 1000) / 10,
  flaggedOrErrored: 0,
  sessions,
  score,
});

const conversion = (users: number, score: number): Candidate => ({
  kind: "client_difference",
  metric: "conversion",
  event: "signed_up",
  leader: { client: "chatgpt", rate: 0.6, converted: Math.round(users * 0.6), users },
  trailer: { client: "claude", rate: 0.2, converted: Math.round(users * 0.2), users },
  pointsChange: 40,
  score,
});

describe("rankCandidates", () => {
  it("rankCandidates drops candidates under 10 sessions or under 10% change and keeps at most 2 per kind", () => {
    const ranked = rankCandidates([
      growth("small", 8, 4, 999), // under 10 sessions
      growth("flat", 105, 100, 998), // under 10% change
      growth("a", 40, 20, 800),
      growth("b", 30, 20, 300),
      growth("c", 60, 20, 900),
      dropoff(9, 0.8, 0.4, 950), // under 10 sessions
      dropoff(20, 0.5, 0.47, 940), // 6% relative change
      conversion(4, 990), // under 5 users
      conversion(5, 100),
      { kind: "new_intent", intentId: "int_n", label: "n", sessions: 12, score: 144 },
    ]);
    expect(ranked.map((c) => [c.kind, c.score])).toEqual([
      ["intent_growth", 900],
      ["intent_growth", 800],
      ["new_intent", 144],
    ]);
    expect(rankCandidates([conversion(5, 100)])).toHaveLength(1);
    expect(rankCandidates([{ kind: "new_intent", intentId: "i", label: "n", sessions: 9, score: 81 }])).toEqual([]);
  });
});
