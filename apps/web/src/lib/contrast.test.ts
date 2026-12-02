import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2];
  return out;
}

const tokens: Record<string, Record<string, string>> = {
  light: block(":root"),
  dark: block(".dark"),
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `fg` at `alpha` over `base`, as hex (what a `bg-warn/10` surface looks like). */
function blend(fg: string, base: string, alpha: number): string {
  const ch = (i: number) => {
    const f = parseInt(fg.slice(i, i + 2), 16);
    const b = parseInt(base.slice(i, i + 2), 16);
    return Math.round(f * alpha + b * (1 - alpha)).toString(16).padStart(2, "0");
  };
  return `#${ch(1)}${ch(3)}${ch(5)}`;
}

describe("token contrast", () => {
  it.each(["light", "dark"])("%s: sample banner (text and link on warn/10 over bg) >= 4.5:1", (mode) => {
    const surface = blend(tokens[mode].warn, tokens[mode].bg, 0.1);
    expect(ratio(tokens[mode].text, surface), `${mode} text on banner`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["light", "dark"])("%s: text tokens >= 4.5:1 on bg and panel", (mode) => {
    for (const fg of ["text", "text-muted", "good", "bad", "warn", "accent"])
      for (const bg of ["bg", "panel"]) {
        expect(tokens[mode][fg], `${mode} --${fg}`).toBeDefined();
        expect(tokens[mode][bg], `${mode} --${bg}`).toBeDefined();
        expect(
          ratio(tokens[mode][fg], tokens[mode][bg]),
          `${mode} ${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
  });
});
