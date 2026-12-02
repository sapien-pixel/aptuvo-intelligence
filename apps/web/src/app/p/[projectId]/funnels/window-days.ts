export const MIN_WINDOW_DAYS = 1;
export const MAX_WINDOW_DAYS = 30;

/** The window-days field's text as a whole number of days in 1–30; `fallback` when it isn't a number (e.g. cleared). */
export function clampWindowDays(raw: string, fallback: number): number {
  const n = raw.trim() === "" ? Number.NaN : Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_WINDOW_DAYS, Math.max(MIN_WINDOW_DAYS, n));
}
