import { describe, expect, it } from "vitest";
import { formatDayRange, formatDelta, formatDuration, formatNumber, formatPercent } from "./format";

describe("format", () => {
  it("formatNumber", () => {
    expect(formatNumber(1284)).toBe("1,284");
    expect(formatNumber(12500)).toBe("12.5k");
    expect(formatNumber(1_250_000)).toBe("1.25M");
    expect(formatNumber(999_999)).toBe("1M");
    expect(formatNumber(999_949)).toBe("999.9k");
  });

  it("formatPercent", () => {
    expect(formatPercent(null)).toBe("–");
    expect(formatPercent(0.0612)).toBe("6.1%");
    expect(formatPercent(0.5, 0)).toBe("50%");
  });

  it("formatDelta", () => {
    expect(formatDelta(1284, 1146, { kind: "count", higherIsBetter: true })).toEqual({ text: "+12%", tone: "good" });
    expect(formatDelta(0.061, 0.073, { kind: "rate", higherIsBetter: false })).toEqual({ text: "−1.2 pts", tone: "good" });
    expect(formatDelta(5, 0, { kind: "count", higherIsBetter: true })).toEqual({ text: "new", tone: "neutral" });
    expect(formatDelta(7, 7, { kind: "count", higherIsBetter: true })).toEqual({ text: "no change", tone: "neutral" });
    expect(formatDelta(0, 0, { kind: "count", higherIsBetter: true })).toEqual({ text: "no change", tone: "neutral" });
    expect(formatDelta(null, 3, { kind: "count", higherIsBetter: true })).toBeNull();
    expect(formatDelta(3, null, { kind: "count", higherIsBetter: true })).toBeNull();
  });

  it("formatDelta says no change when the shown change rounds to zero, and shows points for a rate from 0", () => {
    expect(formatDelta(1001, 1000, { kind: "count", higherIsBetter: true })).toEqual({ text: "no change", tone: "neutral" });
    expect(formatDelta(999, 1000, { kind: "count", higherIsBetter: true })).toEqual({ text: "no change", tone: "neutral" });
    expect(formatDelta(0.0801, 0.08, { kind: "rate", higherIsBetter: false })).toEqual({ text: "no change", tone: "neutral" });
    expect(formatDelta(0.05, 0, { kind: "rate", higherIsBetter: false })).toEqual({ text: "+5.0 pts", tone: "bad" });
  });

  it("formatDuration", () => {
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(125_000)).toBe("2m 5s");
    expect(formatDuration(3_900_000)).toBe("1h 05m");
  });

  it("formatDayRange (UTC, end exclusive)", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    expect(formatDayRange(d("2026-11-21"), d("2026-11-28"))).toBe("Nov 21 – 27");
    expect(formatDayRange(d("2026-11-28"), d("2026-12-05"))).toBe("Nov 28 – Dec 4");
    expect(formatDayRange(d("2026-12-29"), d("2027-01-05"))).toBe("Dec 29 – Jan 4");
  });
});
