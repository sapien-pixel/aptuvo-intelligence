import { describe, expect, it } from "vitest";
import { THEME_INIT_SCRIPT, themeFromCookie } from "./theme";

describe("theme", () => {
  it("defaults to dark", () => {
    expect(themeFromCookie(undefined)).toBe("dark");
    expect(themeFromCookie("weird")).toBe("dark");
  });
  it("reads light", () => {
    expect(themeFromCookie("light")).toBe("light");
  });
  it("init script adds dark unless cookie says light", () => {
    for (const [cookie, dark] of [
      ["", true],
      ["theme=light", false],
      ["a=1; theme=dark", true],
      ["theme=light; b=2", false],
    ] as const) {
      const cls = new Set<string>();
      new Function("document", THEME_INIT_SCRIPT)({
        cookie,
        documentElement: {
          classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) },
        },
      });
      expect(cls.has("dark")).toBe(dark);
    }
  });
});
