import { describe, expect, it } from "vitest";
import { LANDING_SNAPSHOT } from "@/server/landing/data";
import { barWidths } from "./bar-scale";

describe("barWidths", () => {
  it("scales the top bar to 100% and the rest relative to it", () => {
    expect(barWidths([50, 25, 10])).toEqual([100, 50, 20]);
  });
  it("finds the top wherever it is", () => {
    expect(barWidths([1, 4, 2])).toEqual([25, 100, 50]);
  });
  it("gives the snapshot's top intent a full bar, not its share of all sessions", () => {
    const widths = barWidths(LANDING_SNAPSHOT.intents.map((i) => i.sessions));
    expect(widths[0]).toBe(100);
    expect(widths[1]).toBeCloseTo((116 / 133) * 100, 1);
  });
  it("handles empty and all-zero input", () => {
    expect(barWidths([])).toEqual([]);
    expect(barWidths([0, 0])).toEqual([0, 0]);
  });
});
