import type { Candidate } from "./candidates";

/** Sessions each window needs before any card is shown. */
export const MIN_WINDOW_SESSIONS = 20;
export const MIN_SESSIONS = 10;
export const MIN_USERS = 5;
export const MIN_RELATIVE_CHANGE = 0.1;
export const MAX_CARDS = 3;
export const MAX_PER_KIND = 2;

const relative = (cur: number, prev: number) =>
  prev > 0 ? Math.abs(cur - prev) / prev : cur > 0 ? Infinity : 0;

/** Whether a candidate has the minimum volume (sessions, or users for conversion rates) and change. */
function qualifies(c: Candidate): boolean {
  switch (c.kind) {
    case "intent_growth":
      return Math.max(c.sessions, c.prevSessions) >= MIN_SESSIONS && relative(c.sessions, c.prevSessions) >= MIN_RELATIVE_CHANGE;
    case "new_intent":
      return c.sessions >= MIN_SESSIONS;
    case "funnel_dropoff":
      return c.sessions >= MIN_SESSIONS && relative(c.curRate, c.prevRate) >= MIN_RELATIVE_CHANGE;
    case "client_difference":
      if (c.metric === "conversion") {
        return (
          Math.min(c.leader.users, c.trailer.users) >= MIN_USERS &&
          relative(c.leader.rate, c.trailer.rate) >= MIN_RELATIVE_CHANGE
        );
      }
      return Math.max(c.sessions, c.prevSessions) >= MIN_SESSIONS && relative(c.sessions, c.prevSessions) >= MIN_RELATIVE_CHANGE;
  }
}

/** The qualifying candidates by score, highest first: at most 3, and at most 2 of one kind. */
export function rankCandidates(c: Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  const perKind = new Map<Candidate["kind"], number>();
  for (const cand of c.filter(qualifies).sort((a, b) => b.score - a.score)) {
    const n = perKind.get(cand.kind) ?? 0;
    if (n >= MAX_PER_KIND) continue;
    perKind.set(cand.kind, n + 1);
    out.push(cand);
    if (out.length === MAX_CARDS) break;
  }
  return out;
}
