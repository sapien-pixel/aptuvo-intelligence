import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { seriesColor } from "./palette";

const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
}

describe("seriesColor", () => {
  it("maps index to a chart token and wraps after five", () => {
    expect(seriesColor(0)).toBe("var(--chart-1)");
    expect(seriesColor(4)).toBe("var(--chart-5)");
    expect(seriesColor(5)).toBe("var(--chart-1)");
  });
});

describe("chart tokens", () => {
  it.each([":root", ".dark"])("%s defines --chart-1..5 as hex", (selector) => {
    const body = block(selector);
    for (let i = 1; i <= 5; i++) expect(body).toMatch(new RegExp(`--chart-${i}:\\s*#[0-9a-fA-F]{6};`));
  });
});
