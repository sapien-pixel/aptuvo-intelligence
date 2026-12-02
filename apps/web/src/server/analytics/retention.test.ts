import { beforeEach, describe, expect, it } from "vitest";
import { getRetention } from "./retention";
import { newProject, toolCall } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("retention-test"));
});

// Friday; the current UTC week starts Monday 2026-11-23.
const NOW = new Date("2026-11-27T12:00:00Z");
const WEEKS = ["09-28", "10-05", "10-12", "10-19", "10-26", "11-02", "11-09", "11-16", "11-23"].map(
  (d) => `2026-${d}`,
);
const N = null;
const u = (id: string) => ({ user_id: id, anonymous_id: `anon_${id}` });
const retention = (o: Partial<Parameters<typeof getRetention>[0]> = {}) =>
  getRetention({ projectId, client: "all", includeSynthetic: true, now: NOW, ...o });
const cohort = (r: Awaited<ReturnType<typeof getRetention>>, week: string) => r.cohorts.find((c) => c.week === week);

describe("getRetention", () => {
  it("retention grid on a fixture: cohort sizes and week-k percentages", async () => {
    await ingest([
      // Cohort 11-02: a returns in weeks 1 and 3; b never returns.
      toolCall({ ...u("a"), timestamp: "2026-11-03T10:00:00Z" }),
      toolCall({ ...u("a"), timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ ...u("a"), timestamp: "2026-11-24T10:00:00Z" }),
      toolCall({ ...u("b"), timestamp: "2026-11-04T10:00:00Z" }),
      // Cohort 11-16: c returns in week 1.
      toolCall({ ...u("c"), timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ ...u("c"), timestamp: "2026-11-23T10:00:00Z" }),
      // First-ever session before the 9 cohorts: in no cohort.
      toolCall({ ...u("old"), timestamp: "2026-09-01T10:00:00Z" }),
      toolCall({ ...u("old"), timestamp: "2026-11-03T10:00:00Z" }),
      // First on ChatGPT (11-02 week), then Claude (11-09 week).
      toolCall({ ...u("e"), client: "chatgpt", timestamp: "2026-11-05T10:00:00Z" }),
      toolCall({ ...u("e"), timestamp: "2026-11-12T10:00:00Z" }),
      // Synthetic user.
      toolCall({ ...u("s"), is_synthetic: true, timestamp: "2026-11-24T10:00:00Z" }),
    ]);

    const r = await retention();
    expect(r.cohorts.map((c) => c.week)).toEqual(WEEKS);
    expect(r.cohorts.map((c) => c.size)).toEqual([0, 0, 0, 0, 0, 3, 0, 1, 1]);
    expect(cohort(r, "2026-11-02")?.pct).toEqual([1, 2 / 3, 0, 1 / 3, N, N, N, N, N]);
    expect(cohort(r, "2026-11-16")?.pct).toEqual([1, 1, N, N, N, N, N, N, N]);
    expect(cohort(r, "2026-11-23")?.pct).toEqual([1, N, N, N, N, N, N, N, N]);

    // Week 0 is the first session on the filtered client.
    const claude = await retention({ client: "claude", includeSynthetic: false });
    expect(claude.cohorts.map((c) => c.size)).toEqual([0, 0, 0, 0, 0, 2, 1, 1, 0]);
    expect(cohort(claude, "2026-11-02")?.pct).toEqual([1, 1 / 2, 0, 1 / 2, N, N, N, N, N]);
    expect(cohort(claude, "2026-11-09")?.pct).toEqual([1, 0, 0, N, N, N, N, N, N]);
  });

  it("a session at Sunday 23:59:59Z is week k; Monday 00:00:00Z is week k+1", async () => {
    await ingest([
      toolCall({ ...u("sun"), timestamp: "2026-11-02T10:00:00Z" }),
      toolCall({ ...u("sun"), timestamp: "2026-11-15T23:59:59Z" }), // week 11-09: k = 1
      toolCall({ ...u("mon"), timestamp: "2026-11-02T10:00:00Z" }),
      toolCall({ ...u("mon"), timestamp: "2026-11-16T00:00:00Z" }), // week 11-16: k = 2
      toolCall({ ...u("first_sun"), timestamp: "2026-11-08T23:59:59Z" }), // cohort 11-02
      toolCall({ ...u("first_mon"), timestamp: "2026-11-09T00:00:00Z" }), // cohort 11-09
    ]);
    const r = await retention();
    expect(cohort(r, "2026-11-02")).toEqual({ week: "2026-11-02", size: 3, pct: [1, 1 / 3, 1 / 3, 0, N, N, N, N, N] });
    expect(cohort(r, "2026-11-09")?.size).toBe(1);
  });

  it("future weeks are null, past empty weeks are 0", async () => {
    await ingest([
      toolCall({ ...u("oldest"), timestamp: "2026-09-28T00:00:00Z" }),
      toolCall({ ...u("newest"), timestamp: "2026-11-27T11:00:00Z" }),
    ]);
    const r = await retention();
    expect(r.cohorts[0].pct).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.cohorts[8].pct).toEqual([1, N, N, N, N, N, N, N, N]);
    expect(r.cohorts[4]).toEqual({ week: "2026-10-26", size: 0, pct: Array(9).fill(N) });
  });

  it("anonymous actors never enter retention", async () => {
    await ingest([
      toolCall({ anonymous_id: "anon1", timestamp: "2026-11-03T10:00:00Z" }),
      toolCall({ anonymous_id: "anon1", timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ ...u("known"), timestamp: "2026-11-03T10:00:00Z" }),
    ]);
    const r = await retention();
    expect(r.cohorts.map((c) => c.size)).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0]);
    expect(cohort(r, "2026-11-02")?.pct).toEqual([1, 0, 0, 0, N, N, N, N, N]);
  });

  it("empty project: retention has 9 cohorts of size 0 with null pct", async () => {
    const r = await retention();
    expect(r.cohorts).toEqual(WEEKS.map((week) => ({ week, size: 0, pct: Array(9).fill(N) })));
  });
});
