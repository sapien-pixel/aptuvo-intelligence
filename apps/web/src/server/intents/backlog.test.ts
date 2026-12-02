import { describe, expect, it } from "vitest";
import { estimateFor, runBacklog } from "./backlog";
import type { LabelResult } from "./label";

const res = (labelled: number, stoppedBy: LabelResult["stoppedBy"] = "batches"): LabelResult => ({
  labelled,
  skipped: 0,
  seeded: false,
  stoppedBy,
});

describe("estimateBacklog", () => {
  it("for 2,000 pending sessions is under $1", () => {
    const e = estimateFor(2000);
    expect(e.batches).toBe(100);
    expect(e.inputTokens).toBe(2000 * 400 + 100 * 1500);
    expect(e.outputTokens).toBe(2000 * 60);
    expect(e.usd).toBeGreaterThan(0);
    expect(e.usd).toBeLessThan(1);
  });
});

describe("runBacklog", () => {
  it("stops after 3 consecutive zero-progress runs even though pending never drops", async () => {
    let calls = 0;
    const r = await runBacklog({ label: async () => (calls++, res(0, "done")), pending: async () => 50 });
    expect(calls).toBe(3);
    expect(r.stoppedBy).toBe("no_progress");
  });

  it("a productive run resets the zero-progress count, and it ends when nothing is pending", async () => {
    const outcomes = [res(0), res(0), res(5), res(0), res(0), res(7, "done")];
    let pending = 12;
    const r = await runBacklog({
      label: async () => {
        const o = outcomes.shift()!;
        pending -= o.labelled;
        return o;
      },
      pending: async () => pending,
    });
    expect(r).toEqual({ labelled: 12, runs: 6, stoppedBy: "empty" });
  });

  it("stops on too_few, and waits before retrying after a lease miss", async () => {
    const waits: number[] = [];
    const outcomes = [res(0, "lease"), res(0, "too_few")];
    const r = await runBacklog({
      label: async () => outcomes.shift()!,
      pending: async () => 3,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(r.stoppedBy).toBe("too_few");
    expect(waits).toEqual([5000]);
  });
});
