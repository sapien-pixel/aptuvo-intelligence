import { describe, expect, it } from "vitest";
import { expandIntent, foldCounts, resolveIntent } from "./merge";
import type { Intent } from "./store";

const i = (id: string, mergedInto: string | null = null): Intent => ({
  id,
  label: id,
  description: "",
  mergedInto,
  createdBy: "claude",
});

describe("merge helpers", () => {
  it("resolves A→B→C chains to C after re-pointing", () => {
    // After re-pointing, A and B both point at C directly.
    const all = [i("A", "C"), i("B", "C"), i("C")];
    expect(resolveIntent(all, "A")).toBe("C");
    expect(resolveIntent(all, "B")).toBe("C");
    expect(resolveIntent(all, "C")).toBe("C");
    expect(resolveIntent(all, "unknown")).toBe("unknown");
    // A not-yet-re-pointed chain still resolves to its end.
    expect(resolveIntent([i("A", "B"), i("B", "C"), i("C")], "A")).toBe("C");
  });

  it("expandIntent returns the target and its merged sources", () => {
    const all = [i("A", "C"), i("B", "C"), i("C"), i("D")];
    expect(expandIntent(all, "C").sort()).toEqual(["A", "B", "C"]);
    expect(expandIntent(all, "D")).toEqual(["D"]);
  });

  it("foldCounts sums merged sources into their target", () => {
    const all = [i("A", "C"), i("C"), i("D")];
    const rows = [
      { intentId: "A", n: 2 },
      { intentId: "C", n: 3 },
      { intentId: "D", n: 1 },
    ];
    const out = foldCounts(all, rows, (a, b) => ({ intentId: a.intentId, n: a.n + b.n }));
    expect(out).toEqual([
      { intentId: "C", n: 5 },
      { intentId: "D", n: 1 },
    ]);
  });
});
