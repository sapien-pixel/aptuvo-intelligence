const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 7;

export type InsightWindows = {
  current: { from: Date; to: Date };
  previous: { from: Date; to: Date };
  /** The current window's exclusive end (today's UTC date), 'YYYY-MM-DD': the `insights` row key. */
  windowEnd: string;
};

/**
 * The last 7 full UTC days vs the 7 before: windows end at the start of the current UTC day, so
 * the numbers don't shift during the day.
 */
export function insightWindows(now: Date = new Date()): InsightWindows {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const span = WINDOW_DAYS * DAY_MS;
  return {
    current: { from: new Date(today - span), to: new Date(today) },
    previous: { from: new Date(today - 2 * span), to: new Date(today - span) },
    windowEnd: new Date(today).toISOString().slice(0, 10),
  };
}
