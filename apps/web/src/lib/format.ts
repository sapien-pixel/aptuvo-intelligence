export type Delta = { text: string; tone: "good" | "bad" | "neutral" };

const MINUS = "−";

function compact(n: number, unit: number, suffix: string, digits: number): string {
  return `${Number((n / unit).toFixed(digits))}${suffix}`;
}

/** 1284 → "1,284", 12500 → "12.5k", 1250000 → "1.25M". Below 10,000 shows full digits. */
export function formatNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return compact(n, 1_000_000, "M", 2);
  if (abs >= 10_000) {
    const k = compact(n, 1_000, "k", 1);
    return Math.abs(Number(k.slice(0, -1))) >= 1000 ? compact(n, 1_000_000, "M", 2) : k;
  }
  return Math.round(n).toLocaleString("en-US");
}

/** Exact count with thousands separators: 12500 → "12,500". For tables, where precision matters. */
export function formatCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** A 0–1 ratio as a percentage; null → "–". */
export function formatPercent(r: number | null, digits = 1): string {
  return r === null ? "–" : `${(r * 100).toFixed(digits)}%`;
}

/**
 * Change versus the previous period. Counts: relative %. Rates (0–1 ratios): percentage points.
 * The tone says whether the change is good, given which direction is better.
 */
export function formatDelta(
  current: number | null,
  previous: number | null,
  opts: { kind: "count" | "rate"; higherIsBetter: boolean },
): Delta | null {
  if (current === null || previous === null) return null;
  if (current === previous) return { text: "no change", tone: "neutral" };
  const sign = (d: number) => (d > 0 ? "+" : MINUS);
  const toneOf = (d: number): Delta["tone"] => (d > 0 === opts.higherIsBetter ? "good" : "bad");
  const NO_CHANGE: Delta = { text: "no change", tone: "neutral" };
  if (opts.kind === "rate") {
    const pts = (current - previous) * 100;
    const mag = Math.abs(pts).toFixed(1);
    return Number(mag) === 0 ? NO_CHANGE : { text: `${sign(pts)}${mag} pts`, tone: toneOf(pts) };
  }
  if (previous === 0) return { text: "new", tone: "neutral" };
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  const mag = Math.abs(pct).toFixed(0);
  return Number(mag) === 0 ? NO_CHANGE : { text: `${sign(pct)}${mag}%`, tone: toneOf(pct) };
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

const DAY_MS = 86_400_000;
const month = (d: Date) => d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });

/** UTC days `[from, toExclusive)` as "Nov 21 – 27", or "Nov 28 – Dec 4" across months. */
export function formatDayRange(from: Date, toExclusive: Date): string {
  const last = new Date(toExclusive.getTime() - DAY_MS);
  const start = `${month(from)} ${from.getUTCDate()}`;
  const end = month(last) === month(from) ? `${last.getUTCDate()}` : `${month(last)} ${last.getUTCDate()}`;
  return `${start} – ${end}`;
}
