import type { StoredInsights } from "../../../../server/insights/store";
import type { BriefingPayload } from "../../../../server/insights/write";

export const EARLY_STATE = "Insights appear once there are two weeks of activity.";
export const NO_CHANGES = "No big changes compared with the previous 7 days.";
/** Shown under "Writing your Briefing…" on a first visit. */
export const WRITING_NOTE = "Refresh in a moment to see it.";
/** Shown instead of WRITING_NOTE to read-only viewers, who cannot start a refresh. */
export const READ_ONLY_WRITING_NOTE = "The Briefing is written daily.";

export type BriefingViewModel = {
  headline: string | null;
  cards: BriefingPayload["cards"];
  footer: string;
  showEarlyState: boolean;
  /** The line shown instead of cards, when there are none to show. */
  note: string | null;
};

function ago(ms: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return plural(Math.floor(ms / 60_000), "minute");
  if (ms < 86_400_000) return plural(Math.floor(ms / 3_600_000), "hour");
  return plural(Math.floor(ms / 86_400_000), "day");
}

export function briefingViewModel(insights: StoredInsights | null, now: Date): BriefingViewModel {
  if (!insights) return { headline: null, cards: [], footer: "", showEarlyState: false, note: WRITING_NOTE };
  const { payload, writtenBy, createdAt } = insights;
  const footer = `Written ${ago(Math.max(0, now.getTime() - createdAt.getTime()))} ${writtenBy === "claude" ? "by Claude" : "from templates"}`;
  if (payload.state === "too_little_data") {
    return { headline: null, cards: [], footer, showEarlyState: true, note: EARLY_STATE };
  }
  if (payload.state === "no_changes") {
    return { headline: payload.headline, cards: [], footer, showEarlyState: false, note: NO_CHANGES };
  }
  return { headline: payload.headline, cards: payload.cards, footer, showEarlyState: false, note: null };
}

/** Link text named by where the card actually goes (card hrefs are relative: /funnels/<id>, /conversions, /intents). */
export function cardLinkText(href: string): string {
  if (href.startsWith("/funnels")) return "See funnel →";
  if (href.startsWith("/conversions")) return "See conversions →";
  if (href.startsWith("/intents")) return "See intents →";
  if (href.startsWith("/sessions")) return "See sessions →";
  return "See details →";
}

type Card = BriefingPayload["cards"][number];
export type CardTone = "good" | "bad" | "neutral";

/** A card's heading, matching its direction; cards stored without one get a neutral heading. */
export function cardHeading(card: Card): { label: string; tone: CardTone } {
  switch (card.kind) {
    case "intent_growth":
      if (card.direction === "up") return { label: "Fastest-growing intent", tone: "good" };
      if (card.direction === "down") return { label: "Shrinking intent", tone: "bad" };
      return { label: "Intent trend", tone: "neutral" };
    case "funnel_dropoff":
      if (card.direction === "down") return { label: "Biggest drop-off", tone: "bad" };
      if (card.direction === "up") return { label: "Funnel improving", tone: "good" };
      return { label: "Funnel change", tone: "neutral" };
    case "new_intent":
      return { label: "New intent", tone: "good" };
    case "client_difference":
      return { label: "Client difference", tone: "neutral" };
  }
}

/** The note to show under the headline: read-only viewers are not told to refresh. */
export function visibleNote(note: string | null, canWrite: boolean): string | null {
  return !canWrite && note === WRITING_NOTE ? READ_ONLY_WRITING_NOTE : note;
}
