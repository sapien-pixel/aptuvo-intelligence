import { describe, expect, it } from "vitest";
import { insightWindows } from "./window";

describe("insightWindows", () => {
  it("insightWindows ends at today's UTC midnight and spans 7+7 days", () => {
    const w = insightWindows(new Date("2026-11-28T15:30:00Z"));
    expect(w.current).toEqual({ from: new Date("2026-11-21T00:00:00Z"), to: new Date("2026-11-28T00:00:00Z") });
    expect(w.previous).toEqual({ from: new Date("2026-11-14T00:00:00Z"), to: new Date("2026-11-21T00:00:00Z") });
    expect(w.windowEnd).toBe("2026-11-28");
    // Exactly at midnight the window is the same day's.
    expect(insightWindows(new Date("2026-11-28T00:00:00Z")).windowEnd).toBe("2026-11-28");
  });
});
