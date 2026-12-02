import { describe, expect, it } from "vitest";
import type { Overview } from "@/server/analytics/overview";
import { keyNumbers } from "./key-numbers";

const base = "/p/prj_1";
const day = (i: number) => `2026-11-${String(10 + i).padStart(2, "0")}`;

function overview(o: Partial<Overview> & { daily?: Overview["daily"] } = {}): Overview {
  return {
    users: 0,
    sessions: 0,
    returningUsers: 0,
    medianSessionMs: null,
    errorRate: null,
    failureRate: null,
    daily: Array.from({ length: 7 }, (_, i) => ({ day: day(i), sessions: 0, users: 0, failed: 0 })),
    byClient: [],
    topTools: [],
    ...o,
  };
}
const conv = (counts: number[]) => counts.map((count, i) => ({ day: day(i), count }));

describe("keyNumbers", () => {
  it("builds four tiles with deltas, hints, series and hrefs", () => {
    const current = overview({
      sessions: 1284,
      users: 300,
      failureRate: 0.061,
      daily: Array.from({ length: 7 }, (_, i) => ({ day: day(i), sessions: 100 + i, users: 40, failed: i === 0 ? 0 : 1 })),
    });
    const previous = overview({ sessions: 1146, users: 300, failureRate: 0.073 });
    const t = keyNumbers({
      current,
      previous,
      conversion: { name: "signed_up", current: conv([1, 2, 3, 4, 5, 6, 7]), previous: conv([0, 0, 0, 0, 0, 0, 10]) },
      base,
    });
    expect(t.map((x) => x.id)).toEqual(["sessions", "users", "conversion", "failure"]);
    expect(t.map((x) => x.label)).toEqual(["Sessions", "Users", "Signed up", "Failure rate"]);
    expect(t[0]).toMatchObject({
      value: 1284,
      format: "count",
      delta: { text: "+12%", tone: "good" },
      hint: "Prior week 1,146",
      href: `${base}/sessions?days=7`,
    });
    expect(t[0].series).toEqual([100, 101, 102, 103, 104, 105, 106]);
    expect(t[1].delta).toEqual({ text: "no change", tone: "neutral" });
    expect(t[1].href).toBe(`${base}/users?days=7`);
    expect(t[2]).toMatchObject({ value: 28, delta: { text: "+180%", tone: "good" }, hint: "Prior week 10", href: `${base}/conversions?days=7` });
    expect(t[3]).toMatchObject({
      value: 0.061,
      format: "percent",
      delta: { text: "−1.2 pts", tone: "good" },
      hint: "Prior week 7.3%",
      href: `${base}/sessions?days=7&flag=any`,
    });
    expect(t[3].series).toEqual([0, ...[1, 2, 3, 4, 5, 6].map((i) => 1 / (100 + i))]);
  });

  it("prior zero reads as new", () => {
    const t = keyNumbers({ current: overview({ sessions: 5, users: 2 }), previous: overview(), conversion: null, base });
    expect(t[0].delta).toEqual({ text: "new", tone: "neutral" });
    expect(t[1].delta).toEqual({ text: "new", tone: "neutral" });
  });

  it("empty project: zeros, no change, null failure rate, no NaN", () => {
    const t = keyNumbers({
      current: overview(),
      previous: overview(),
      conversion: { name: "signed_up", current: conv([0, 0, 0, 0, 0, 0, 0]), previous: conv([0, 0, 0, 0, 0, 0, 0]) },
      base,
    });
    expect(t[0]).toMatchObject({ value: 0, delta: { text: "no change", tone: "neutral" } });
    expect(t[3]).toMatchObject({ value: null, delta: null, hint: null });
    expect(t[3].series).toEqual([0, 0, 0, 0, 0, 0, 0]);
    const json = JSON.stringify(t);
    expect(json).not.toContain("NaN");
    for (const x of t) expect(x.series.every((n) => Number.isFinite(n))).toBe(true);
  });

  it("no key conversion yields a setup tile", () => {
    const t = keyNumbers({ current: overview(), previous: overview(), conversion: null, base });
    expect(t[2]).toEqual({
      id: "conversion",
      label: "Key conversion",
      value: null,
      format: "count",
      delta: null,
      series: [],
      hint: null,
      href: `${base}/setup`,
      setup: true,
    });
  });
});
