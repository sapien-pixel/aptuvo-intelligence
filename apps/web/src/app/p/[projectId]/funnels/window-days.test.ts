import { describe, expect, it } from "vitest";
import { clampWindowDays } from "./window-days";

describe("clampWindowDays", () => {
  it("keeps 1–30, clamps outside it, and falls back to the last valid value when not a number", () => {
    expect(clampWindowDays("7", 3)).toBe(7);
    expect(clampWindowDays("30", 3)).toBe(30);
    expect(clampWindowDays("0", 3)).toBe(1);
    expect(clampWindowDays("-4", 3)).toBe(1);
    expect(clampWindowDays("45", 3)).toBe(30);
    expect(clampWindowDays("2.7", 3)).toBe(2);
    expect(clampWindowDays("", 3)).toBe(3);
    expect(clampWindowDays("abc", 12)).toBe(12);
  });
});
