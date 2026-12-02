import { describe, expect, it } from "vitest";
import type { IntentStat } from "@/server/analytics/intents";
import { topIntents } from "./top-intents";

const stat = (o: Partial<IntentStat>): IntentStat => ({
  intentId: "i",
  label: "Intent",
  description: "",
  sessions: 0,
  prevSessions: 0,
  trend: null,
  success: null,
  madeUpId: null,
  converts: null,
  ...o,
});

describe("topIntents", () => {
  it("keeps the busiest n and says how each changed vs the prior week", () => {
    const rows = topIntents(
      [
        stat({ intentId: "a", label: "A", sessions: 50, prevSessions: 100, trend: -0.5 }),
        stat({ intentId: "b", label: "B", sessions: 188, prevSessions: 142, trend: 0.3239 }),
        stat({ intentId: "c", label: "C", sessions: 20, trend: "new" }),
        stat({ intentId: "d", label: "D", sessions: 60, prevSessions: 60, trend: 0 }),
      ],
      3,
    );
    expect(rows.map((r) => r.id)).toEqual(["b", "d", "a"]);
    expect(rows.map((r) => r.change)).toEqual(["+32% vs prior week", "No change vs prior week", "−50% vs prior week"]);
  });

  it("new intents read 'New this week'; no trend falls back to the share of sessions", () => {
    const rows = topIntents(
      [stat({ intentId: "a", sessions: 30, trend: "new" }), stat({ intentId: "b", sessions: 10, trend: null })],
      5,
    );
    expect(rows.map((r) => r.change)).toEqual(["New this week", "25% of sessions"]);
  });
});
