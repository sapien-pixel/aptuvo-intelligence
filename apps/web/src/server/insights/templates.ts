import type { ClientKind } from "@tributary/schema";
import type { Candidate } from "./candidates";
import { MIN_WINDOW_SESSIONS } from "./rank";

/**
 * Deterministic copy for every card and the headline: used when Claude is off or fails, and for
 * any part of Claude's text that fails the number check. Every number printed here is in
 * `briefingInput` (a test holds this).
 */

const CLIENT_NAMES: Record<ClientKind, string> = { chatgpt: "ChatGPT", claude: "Claude", other: "Other clients" };
const percent = (rate: number) => `${Math.round(rate * 100)}%`;
const count = (n: number) => n.toLocaleString("en-US");

/** Candidate fields Claude never sees: the ranking score and the ids used for links. */
const HIDDEN = new Set(["score", "intentId", "funnelId"]);

/** A candidate as Claude (and the number check) sees it. */
const view = (c: Candidate): Record<string, unknown> =>
  Object.fromEntries(Object.entries(c).filter(([k]) => !HIDDEN.has(k)));

/** The computed input for the briefing: the prompt's JSON and what the number check allows. */
export function briefingInput(cards: Candidate[], currentSessions: number, previousSessions: number) {
  return {
    window: "last 7 days vs the 7 days before",
    currentSessions,
    previousSessions,
    sessionsChangePct:
      previousSessions > 0 ? Math.round(((currentSessions - previousSessions) / previousSessions) * 100) : null,
    cards: cards.map(view),
  };
}

export function templateCard(c: Candidate): { title: string; body: string } {
  switch (c.kind) {
    case "intent_growth": {
      const up = c.sessions > c.prevSessions;
      return {
        title: `${c.label} ${up ? "is growing" : "is shrinking"}`,
        body: `${c.label} had ${count(c.sessions)} sessions in the last 7 days, ${up ? "up" : "down"} ${Math.abs(c.changePct)}% from ${count(c.prevSessions)} in the 7 days before.`,
      };
    }
    case "new_intent":
      return {
        title: `New intent: ${c.label}`,
        body: `${c.label} showed up with ${count(c.sessions)} sessions in the last 7 days and none in the 7 days before.`,
      };
    case "funnel_dropoff": {
      const worse = c.curRate < c.prevRate;
      const issues =
        worse && c.flaggedOrErrored > 0
          ? ` ${count(c.flaggedOrErrored)} of the ${c.unit} that stopped there had errors or flagged calls.`
          : "";
      return {
        title: `${c.step} ${worse ? "is losing more" : "is converting better"}`,
        body: `In ${c.funnel}, ${percent(c.curRate)} of the ${count(c.sessions)} ${c.unit} at the step before reached ${c.step} in the last 7 days, ${worse ? "down" : "up"} from ${percent(c.prevRate)} (${Math.abs(c.pointsChange)} points).${issues}`,
      };
    }
    case "client_difference": {
      if (c.metric === "conversion") {
        const leader = CLIENT_NAMES[c.leader.client];
        return {
          title: `${leader} users convert more`,
          body: `${percent(c.leader.rate)} of identified ${leader} users (${count(c.leader.converted)} of ${count(c.leader.users)}) did ${c.event} in the last 7 days, against ${percent(c.trailer.rate)} on ${CLIENT_NAMES[c.trailer.client]}.`,
        };
      }
      const name = CLIENT_NAMES[c.client];
      const up = c.sessions > c.prevSessions;
      const change = c.changePct === null ? "up from none" : `${up ? "up" : "down"} ${Math.abs(c.changePct)}% from ${count(c.prevSessions)}`;
      return {
        title: `${name} sessions ${up ? "up" : "down"}`,
        body: `${name} had ${count(c.sessions)} sessions in the last 7 days, ${change} in the 7 days before.`,
      };
    }
  }
}

/** One sentence on the last 7 days vs the 7 before; the state (too little data, no changes) follows from the inputs. */
export function templateHeadline(cards: Candidate[], currentSessions: number, previousSessions: number): string {
  if (currentSessions < MIN_WINDOW_SESSIONS || previousSessions < MIN_WINDOW_SESSIONS) {
    return "Insights appear once there are two weeks of activity.";
  }
  const { sessionsChangePct: change } = briefingInput(cards, currentSessions, previousSessions);
  const trend =
    change === 0 || change === null
      ? `level with the 7 days before`
      : `${change > 0 ? "up" : "down"} ${Math.abs(change)}% from ${count(previousSessions)} in the 7 days before`;
  const tail = cards.length === 0 ? ", with no big changes." : ".";
  return `${count(currentSessions)} sessions in the last 7 days, ${trend}${tail}`;
}
