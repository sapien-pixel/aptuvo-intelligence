import { z } from "zod";
import { AiError, callTool, type ClaudeLike } from "../ai/claude";
import { type Candidate, computeCandidates } from "./candidates";
import { findInventedNumbers } from "./numbers";
import { MIN_WINDOW_SESSIONS, rankCandidates } from "./rank";
import { briefingInput, templateCard, templateHeadline } from "./templates";

export type BriefingPayload = {
  headline: string;
  /**
   * `direction`: whether the change is up (growth, a better rate) or down. Rows stored before it
   * existed have none.
   */
  cards: { kind: Candidate["kind"]; direction?: "up" | "down"; title: string; body: string; href: string }[];
  currentSessions: number;
  previousSessions: number;
  state: "ok" | "too_little_data" | "no_changes";
};

const KINDS = ["intent_growth", "new_intent", "funnel_dropoff", "client_difference"] as const;
const HEADLINE_MAX = 200;
const TITLE_MAX = 60;
const BODY_MAX = 220;
const MAX_TOKENS = 1024;

const BriefingSchema = z.object({
  headline: z.string().min(1).max(HEADLINE_MAX),
  cards: z.array(z.object({ kind: z.enum(KINDS), title: z.string().min(1).max(TITLE_MAX), body: z.string().min(1).max(BODY_MAX) })),
});

const TOOL = {
  name: "write_briefing",
  description: "Write the Briefing: a headline and one card per input card, in the same order.",
  input_schema: {
    type: "object",
    properties: {
      headline: { type: "string", maxLength: HEADLINE_MAX, description: "One sentence on the last 7 days vs the 7 before." },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: [...KINDS] },
            title: { type: "string", maxLength: TITLE_MAX },
            body: { type: "string", maxLength: BODY_MAX },
          },
          required: ["kind", "title", "body"],
        },
      },
    },
    required: ["headline", "cards"],
  },
};

const SYSTEM = `You write the weekly Briefing for a product analytics dashboard. The input JSON compares the
last 7 days with the 7 days before: total sessions and the most notable changes ("cards").

Write a one-sentence headline and exactly one card per input card, in the input order and with the
same kind. Each card has a short title and a one- or two-sentence body saying what changed and why it
matters.

Numbers: cite only numbers that appear in the input. Rates between 0 and 1 may be written as
percentages (0.48 as 48%). changePct is a relative change in percent; pointsChange is a difference in
percentage points. Never compute, estimate or round to a new number; text with any other number is
discarded. Use digits for every quantity; don't use words like 'doubled', 'half' or 'three times'.`;

function direction(c: Candidate): "up" | "down" {
  switch (c.kind) {
    case "intent_growth":
      return c.sessions > c.prevSessions ? "up" : "down";
    case "new_intent":
      return "up";
    case "funnel_dropoff":
      return c.curRate < c.prevRate ? "down" : "up";
    case "client_difference":
      return c.metric === "conversion" || c.sessions > c.prevSessions ? "up" : "down";
  }
}

const href = (c: Candidate) =>
  c.kind === "funnel_dropoff" ? `/funnels/${c.funnelId}` : c.kind === "client_difference" ? "/conversions" : "/intents";

export type WriteDeps = {
  claude: ClaudeLike | null;
  /** Test seam; defaults to the real candidates query. */
  computeCandidates?: typeof computeCandidates;
};

/**
 * The Briefing for the insight windows ending today. Claude writes the text from the ranked
 * candidates; any headline or card with a number not in the input is replaced by its template,
 * and a null client or any AiError means templates throughout.
 */
export async function writeBriefing(
  deps: WriteDeps,
  projectId: string,
  now: Date = new Date(),
): Promise<{ payload: BriefingPayload; writtenBy: "claude" | "template" }> {
  const { candidates, currentSessions, previousSessions } = await (deps.computeCandidates ?? computeCandidates)(
    projectId,
    true,
    now,
  );
  const enough = currentSessions >= MIN_WINDOW_SESSIONS && previousSessions >= MIN_WINDOW_SESSIONS;
  const ranked = enough ? rankCandidates(candidates) : [];
  const state: BriefingPayload["state"] = !enough ? "too_little_data" : ranked.length === 0 ? "no_changes" : "ok";
  const template: BriefingPayload = {
    headline: templateHeadline(ranked, currentSessions, previousSessions),
    cards: ranked.map((c) => ({ kind: c.kind, direction: direction(c), ...templateCard(c), href: href(c) })),
    currentSessions,
    previousSessions,
    state,
  };
  if (state !== "ok" || !deps.claude) return { payload: template, writtenBy: "template" };

  const input = briefingInput(ranked, currentSessions, previousSessions);
  let out: z.infer<typeof BriefingSchema>;
  try {
    out = await callTool(
      { claude: deps.claude, projectId },
      { system: SYSTEM, user: `<input>\n${JSON.stringify(input)}\n</input>`, tool: TOOL, schema: BriefingSchema, maxTokens: MAX_TOKENS },
    );
  } catch (e) {
    if (e instanceof AiError) return { payload: template, writtenBy: "template" };
    throw e;
  }

  const passes = (text: string) => findInventedNumbers(text, input).length === 0;
  let kept = 0;
  const headline = passes(out.headline) ? (kept++, out.headline) : template.headline;
  const cards = ranked.map((c, i) => {
    const written = out.cards[i];
    if (written && written.kind === c.kind && passes(`${written.title}\n${written.body}`)) {
      kept++;
      return { kind: c.kind, direction: direction(c), title: written.title, body: written.body, href: href(c) };
    }
    return template.cards[i]!;
  });
  return { payload: { ...template, headline, cards }, writtenBy: kept > 0 ? "claude" : "template" };
}
