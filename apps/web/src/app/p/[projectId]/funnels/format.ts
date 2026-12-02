import type { FunnelDef } from "@/server/analytics/funnels";

export function windowLabel(f: Pick<FunnelDef, "windowKind" | "windowDays">): string {
  if (f.windowKind === "session") return "Within one session";
  return `Same identified user within ${f.windowDays} ${f.windowDays === 1 ? "day" : "days"}`;
}

export const pct = (r: number | null) => (r === null ? "–" : `${(r * 100).toFixed(1)}%`);
