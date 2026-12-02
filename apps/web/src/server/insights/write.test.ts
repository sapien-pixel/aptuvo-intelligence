import { beforeEach, describe, expect, it } from "vitest";
import { createFakeIntentClaude } from "../ai/fake-claude";
import { newProject } from "../analytics/test-fixtures";
import type { Candidate } from "./candidates";
import { templateCard, templateHeadline } from "./templates";
import { writeBriefing } from "./write";

const NOW = new Date("2026-11-22T12:00:00Z");
let projectId: string;
beforeEach(async () => {
  ({ projectId } = await newProject("insights-write"));
});

const growth: Candidate = {
  kind: "intent_growth",
  intentId: "int_a",
  label: "Plan a trip",
  sessions: 31,
  prevSessions: 20,
  changePct: 55,
  score: 341,
};
const dropoff: Candidate = {
  kind: "funnel_dropoff",
  funnelId: "fnl_main",
  funnel: "Main",
  step: "book",
  unit: "sessions",
  prevRate: 0.8,
  curRate: 0.48,
  pointsChange: -32,
  flaggedOrErrored: 4,
  sessions: 25,
  score: 800,
};
const conversion: Candidate = {
  kind: "client_difference",
  metric: "conversion",
  event: "signed_up",
  leader: { client: "chatgpt", rate: 0.6, converted: 6, users: 10 },
  trailer: { client: "claude", rate: 0.2, converted: 2, users: 10 },
  pointsChange: 40,
  score: 400,
};
const compute =
  (candidates: Candidate[], currentSessions = 120, previousSessions = 100) =>
  async () => ({ candidates, currentSessions, previousSessions });

describe("writeBriefing", () => {
  it("writeBriefing replaces only the card with an invented number by its template", async () => {
    const claude = createFakeIntentClaude((tool) =>
      tool === "write_briefing"
        ? {
            headline: "120 sessions in the last 7 days, up 20% on the 7 before",
            cards: [
              { kind: "funnel_dropoff", title: "Booking is leaking", body: "Only 48% reach book now, down from 80%; 4 stopped with errors." },
              { kind: "client_difference", title: "ChatGPT converts better", body: "ChatGPT users convert at 60%, 37% more than Claude." },
              { kind: "intent_growth", title: "Trip planning grows", body: "Plan a trip rose 55% to 31 sessions." },
            ],
          }
        : {},
    );
    const r = await writeBriefing(
      { claude, computeCandidates: compute([growth, dropoff, conversion]) },
      projectId,
      NOW,
    );
    expect(claude.calls).toHaveLength(1);
    expect(claude.calls[0]!.user).toContain('"curRate":0.48');
    expect(claude.calls[0]!.user).not.toContain("score");
    expect(r.writtenBy).toBe("claude");
    expect(r.payload).toEqual({
      headline: "120 sessions in the last 7 days, up 20% on the 7 before",
      cards: [
        { kind: "funnel_dropoff", direction: "down", title: "Booking is leaking", body: "Only 48% reach book now, down from 80%; 4 stopped with errors.", href: "/funnels/fnl_main" },
        { kind: "client_difference", direction: "up", ...templateCard(conversion), href: "/conversions" },
        { kind: "intent_growth", direction: "up", title: "Trip planning grows", body: "Plan a trip rose 55% to 31 sessions.", href: "/intents" },
      ],
      currentSessions: 120,
      previousSessions: 100,
      state: "ok",
    });
  });

  it("replaces a headline with an invented number and a card whose kind does not match", async () => {
    const claude = createFakeIntentClaude(() => ({
      headline: "A 3x jump in trip planning",
      cards: [{ kind: "new_intent", title: "Trips", body: "Plan a trip grew." }],
    }));
    const r = await writeBriefing({ claude, computeCandidates: compute([growth]) }, projectId, NOW);
    expect(r.payload.headline).toBe(templateHeadline([growth], 120, 100));
    expect(r.payload.cards).toEqual([{ kind: "intent_growth", direction: "up", ...templateCard(growth), href: "/intents" }]);
    expect(r.writtenBy).toBe("template");
  });

  it("writeBriefing uses templates when claude is null or throws", async () => {
    const expected = {
      headline: templateHeadline([dropoff, growth], 120, 100),
      cards: [
        { kind: "funnel_dropoff", direction: "down", ...templateCard(dropoff), href: "/funnels/fnl_main" },
        { kind: "intent_growth", direction: "up", ...templateCard(growth), href: "/intents" },
      ],
      currentSessions: 120,
      previousSessions: 100,
      state: "ok",
    };
    const none = await writeBriefing({ claude: null, computeCandidates: compute([growth, dropoff]) }, projectId, NOW);
    expect(none).toEqual({ payload: expected, writtenBy: "template" });

    const failing = createFakeIntentClaude(() => {
      throw new Error("overloaded");
    });
    const thrown = await writeBriefing({ claude: failing, computeCandidates: compute([growth, dropoff]) }, projectId, NOW);
    expect(thrown).toEqual({ payload: expected, writtenBy: "template" });
  });

  it("gives every card the direction of its change", async () => {
    const shrinking: Candidate = { ...growth, sessions: 10, prevSessions: 20, changePct: -50 };
    const improving: Candidate = { ...dropoff, curRate: 0.9, prevRate: 0.5, pointsChange: 40 };
    const fresh: Candidate = { kind: "new_intent", intentId: "int_n", label: "Rent a car", sessions: 12, score: 144 };
    const r = await writeBriefing({ claude: null, computeCandidates: compute([shrinking, improving, fresh]) }, projectId, NOW);
    const byKind = Object.fromEntries(r.payload.cards.map((c) => [c.kind, c.direction]));
    expect(byKind).toEqual({ intent_growth: "down", funnel_dropoff: "up", new_intent: "up" });
  });

  it("tells Claude to write every quantity in digits", async () => {
    const fake = createFakeIntentClaude();
    const systems: string[] = [];
    const claude = {
      messages: {
        create(p: Parameters<typeof fake.messages.create>[0]) {
          systems.push(String(p.system));
          return fake.messages.create(p);
        },
      },
    };
    await writeBriefing({ claude, computeCandidates: compute([growth]) }, projectId, NOW);
    expect(systems[0]).toContain("Use digits for every quantity; don't use words like 'doubled', 'half' or 'three times'.");
  });

  it("state is too_little_data under 20 sessions in either window", async () => {
    const claude = createFakeIntentClaude();
    for (const [cur, prev] of [
      [19, 100],
      [100, 19],
    ]) {
      const r = await writeBriefing({ claude, computeCandidates: compute([growth], cur, prev) }, projectId, NOW);
      expect(r.payload).toMatchObject({ state: "too_little_data", cards: [], currentSessions: cur, previousSessions: prev });
      expect(r.writtenBy).toBe("template");
    }
    const quiet = await writeBriefing({ claude, computeCandidates: compute([], 50, 50) }, projectId, NOW);
    expect(quiet.payload).toMatchObject({ state: "no_changes", cards: [] });
    expect(claude.calls).toHaveLength(0);
  });

  it("the default fake writes a briefing that passes the check", async () => {
    const claude = createFakeIntentClaude();
    const r = await writeBriefing({ claude, computeCandidates: compute([growth, dropoff]) }, projectId, NOW);
    expect(r.writtenBy).toBe("claude");
    expect(r.payload.headline).not.toBe(templateHeadline([dropoff, growth], 120, 100));
    expect(r.payload.cards.map((c) => c.title)).not.toEqual([templateCard(dropoff).title, templateCard(growth).title]);
  });
});
