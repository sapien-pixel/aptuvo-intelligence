/**
 * The no-invented-numbers check (spec §7.3): every standalone number in Claude's text must come
 * from the computed input, allowing simple rounding, percent forms of rates and "1 in 4" style
 * fractions. Digits inside words or ids ("Q3", "int_abc1") are not numbers.
 */

/** Window lengths the copy may always mention ("last 7 days", "14 days"). */
const CONSTANTS = [7, 14];
const MAX_FRACTION_DENOMINATOR = 10;
const FRACTION_TOLERANCE = 0.05;

/**
 * A standalone number: digits (thousands separators allowed), an optional decimal part and an
 * optional `%` or `x` suffix, not touching a word character or a preceding decimal point.
 */
const NUMBER = /(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%|x(?!\w))?(?!\w)/g;
const FRACTION = /(?<![\w.])(\d+) in (\d+)(?![\w.%])/g;

const canonical = (digits: string, fraction = "") => String(Number(digits.replace(/,/g, "") + fraction));
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

function tokens(text: string): { raw: string; value: string }[] {
  return [...text.matchAll(NUMBER)].map((m) => ({ raw: m[0], value: canonical(m[1]!, m[2]) }));
}

/** Every number the text may cite for this input (canonical strings, plus "N in M" phrases). */
export function allowedNumbers(input: unknown): Set<string> {
  const allowed = new Set<string>(CONSTANTS.map(String));
  const rates: number[] = [];
  const addNumber = (n: number) => {
    if (!Number.isFinite(n)) return;
    for (const x of new Set([n, Math.abs(n)])) {
      for (const places of [0, 1, 2]) allowed.add(String(round(x, places)));
      allowed.add(String(x));
    }
    const a = Math.abs(n);
    if (a <= 1) {
      rates.push(a);
      allowed.add(String(Math.round(a * 100)));
      allowed.add(String(round(a * 100, 1)));
    }
  };
  const walk = (v: unknown) => {
    if (typeof v === "number") addNumber(v);
    else if (typeof v === "string") for (const t of tokens(v)) allowed.add(t.value);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);

  for (let m = 1; m <= MAX_FRACTION_DENOMINATOR; m++) {
    for (let n = 0; n <= m; n++) {
      if (rates.some((r) => Math.abs(n / m - r) <= FRACTION_TOLERANCE)) allowed.add(`${n} in ${m}`);
    }
  }
  return allowed;
}

/**
 * The numbers in `text` (as written) that the input doesn't allow; empty when the text passes. An
 * "N in M" phrase is judged whole: it passes only when it matches an input rate, even if N and M
 * are themselves input numbers.
 */
export function findInventedNumbers(text: string, input: unknown): string[] {
  const allowed = allowedNumbers(input);
  const invented: string[] = [];
  const rest = text.replace(FRACTION, (phrase, n: string, m: string) => {
    if (!allowed.has(`${Number(n)} in ${Number(m)}`)) invented.push(phrase);
    return " ".repeat(phrase.length);
  });
  return [...invented, ...tokens(rest).filter((t) => !allowed.has(t.value)).map((t) => t.raw)];
}
