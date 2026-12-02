import type { IntentStat } from "@/server/analytics/intents";

export type TopIntent = { id: string; label: string; sessions: number; change: string };

const MINUS = "−";

function change(s: IntentStat, total: number): string {
  if (s.trend === "new") return "New this week";
  if (s.trend === null) return `${total > 0 ? Math.round((s.sessions / total) * 100) : 0}% of sessions`;
  const pct = Math.round(s.trend * 100);
  if (pct === 0) return "No change vs prior week";
  return `${pct > 0 ? "+" : MINUS}${Math.abs(pct)}% vs prior week`;
}

/** The busiest `n` intents, each with how it changed vs the prior week (its share of sessions when there's no trend). */
export function topIntents(stats: IntentStat[], n: number): TopIntent[] {
  const total = stats.reduce((t, s) => t + s.sessions, 0);
  return [...stats]
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, n)
    .map((s) => ({ id: s.intentId, label: s.label, sessions: s.sessions, change: change(s, total) }));
}
