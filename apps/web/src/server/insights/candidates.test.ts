import { describe, expect, it } from "vitest";
import type { Ev } from "../analytics/test-fixtures";
import { createFunnel, setDefaultFunnel } from "../funnels-store";
import { setKeyConversion } from "../key-conversion";
import { computeCandidates } from "./candidates";
import { insightsProject } from "./test-helpers";

// Current window [2026-11-15, 2026-11-22), previous [2026-11-08, 2026-11-15).
const NOW = new Date("2026-11-22T12:00:00Z");
const CUR = "2026-11-18T10:00:00Z";
const PREV = "2026-11-10T10:00:00Z";
const range = (n: number, from = 0) => Array.from({ length: n }, (_, i) => i + from);

describe("computeCandidates", () => {
  it("computeCandidates reports intent growth, funnel drop-off with flagged/errored counts, and client conversion difference", async () => {
    const p = await insightsProject();
    const events: Ev[] = [];
    // Previous: 10 anonymous Claude sessions, all a -> b.
    for (const i of range(10)) events.push(...p.session(`p${i}`, PREV, ["a", "b"]));
    // Current: 20 identified sessions (c0-c9 ChatGPT, c10-c19 Claude); c0-c7 reach b; of the 12
    // that stop at a, c8-c10 errored and c11 was flagged. c0-c5 and c10-c11 convert.
    for (const i of range(20)) {
      const client = i < 10 ? "chatgpt" : "claude";
      const who = { user_id: `u${i}`, client };
      const first = i >= 8 && i <= 10 ? { tool_name: "a", is_error: true } : i === 11 ? { tool_name: "a", suspect_fabricated_id: true } : "a";
      events.push(...p.session(`c${i}`, CUR, i < 8 ? ["a", "b"] : [first], who));
      if (i <= 5 || i === 10 || i === 11) events.push(p.converts(`c${i}`, CUR, who));
    }
    // A new intent: 10 current sessions outside the funnel.
    for (const i of range(10)) events.push(...p.session(`n${i}`, CUR, ["z"]));
    await p.ingest(events);
    const alpha = await p.label("Alpha", (a) => /^[pc]\d+$/.test(a) || /^u\d+$/.test(a));
    const beta = await p.label("Beta", (a) => a.startsWith("n"));
    const funnel = await createFunnel(p.projectId, {
      name: "Main",
      steps: [
        { kind: "tool", tool: "a" },
        { kind: "tool", tool: "b" },
      ],
      windowKind: "session",
      windowDays: 7,
    });
    await setDefaultFunnel(p.projectId, funnel.id);
    await setKeyConversion(p.projectId, "signed_up");

    const r = await computeCandidates(p.projectId, true, NOW);
    expect(r.currentSessions).toBe(30);
    expect(r.previousSessions).toBe(10);
    const byKind = (k: string) => r.candidates.filter((c) => c.kind === k);
    expect(byKind("intent_growth")).toEqual([
      { kind: "intent_growth", intentId: alpha, label: "Alpha", sessions: 20, prevSessions: 10, changePct: 100, score: 200 },
    ]);
    expect(byKind("new_intent")).toEqual([{ kind: "new_intent", intentId: beta, label: "Beta", sessions: 10, score: 100 }]);
    expect(byKind("funnel_dropoff")).toEqual([
      {
        kind: "funnel_dropoff",
        funnelId: funnel.id,
        funnel: "Main",
        step: "b",
        unit: "sessions",
        prevRate: 1,
        curRate: 0.4,
        pointsChange: -60,
        flaggedOrErrored: 4,
        sessions: 20,
        score: 1200,
      },
    ]);
    expect(byKind("client_difference")).toEqual([
      {
        kind: "client_difference",
        metric: "conversion",
        event: "signed_up",
        leader: { client: "chatgpt", rate: 0.6, converted: 6, users: 10 },
        trailer: { client: "claude", rate: 0.2, converted: 2, users: 10 },
        pointsChange: 40,
        score: 400,
      },
    ]);
  });

  it("client_difference falls back to sessions per client without a key conversion", async () => {
    const p = await insightsProject();
    const events: Ev[] = [];
    for (const i of range(10)) events.push(...p.session(`pc${i}`, PREV, ["a"], { client: "claude" }));
    for (const i of range(10)) events.push(...p.session(`pg${i}`, PREV, ["a"], { client: "chatgpt" }));
    for (const i of range(20)) events.push(...p.session(`cc${i}`, CUR, ["a"], { client: "claude" }));
    for (const i of range(11)) events.push(...p.session(`cg${i}`, CUR, ["a"], { client: "chatgpt" }));
    await p.ingest(events);

    const r = await computeCandidates(p.projectId, true, NOW);
    expect(r).toMatchObject({ currentSessions: 31, previousSessions: 20 });
    expect(r.candidates.filter((c) => c.kind === "client_difference")).toEqual([
      { kind: "client_difference", metric: "sessions", client: "claude", sessions: 20, prevSessions: 10, changePct: 100, score: 200 },
    ]);
  });

  it("client_difference falls back to sessions per client when a key conversion is set but a client has under 5 users", async () => {
    const p = await insightsProject();
    const events: Ev[] = [];
    for (const i of range(10)) events.push(...p.session(`pc${i}`, PREV, ["a"], { client: "claude" }));
    for (const i of range(10)) events.push(...p.session(`pg${i}`, PREV, ["a"], { client: "chatgpt" }));
    // Current: 10 identified ChatGPT users; Claude has 20 sessions but only 3 identified users.
    for (const i of range(10)) {
      const who = { user_id: `g${i}`, client: "chatgpt" };
      events.push(...p.session(`cg${i}`, CUR, ["a"], who));
      if (i < 4) events.push(p.converts(`cg${i}`, CUR, who));
    }
    for (const i of range(20)) {
      const who = i < 3 ? { user_id: `c${i}`, client: "claude" } : { client: "claude" };
      events.push(...p.session(`cc${i}`, CUR, ["a"], who));
    }
    await p.ingest(events);
    await setKeyConversion(p.projectId, "signed_up");

    const r = await computeCandidates(p.projectId, true, NOW);
    expect(r.candidates.filter((c) => c.kind === "client_difference")).toEqual([
      { kind: "client_difference", metric: "sessions", client: "claude", sessions: 20, prevSessions: 10, changePct: 100, score: 200 },
    ]);
  });

  it("no funnel_dropoff candidate when the project has no default funnel", async () => {
    const p = await insightsProject();
    const events: Ev[] = [];
    for (const i of range(10)) events.push(...p.session(`p${i}`, PREV, ["a", "b"]));
    for (const i of range(20)) events.push(...p.session(`c${i}`, CUR, i < 5 ? ["a", "b"] : ["a"]));
    await p.ingest(events);
    const r = await computeCandidates(p.projectId, true, NOW);
    expect(r.currentSessions).toBe(20);
    expect(r.candidates.some((c) => c.kind === "funnel_dropoff")).toBe(false);
  });
});
