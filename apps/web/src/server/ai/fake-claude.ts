import type Anthropic from "@anthropic-ai/sdk";
import { SESSION_MARKER } from "../intents/constants";

export { SESSION_MARKER };

export type FakeScript = (toolName: string, input: unknown) => unknown;
export type FakeIntentClaude = {
  messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
  calls: { tool: string; user: string }[];
};

const SEED_LABELS = [
  "Plan a trip",
  "Compare options",
  "Check prices",
  "Book a trip",
  "Save an itinerary",
  "Ask for details",
  "Change a booking",
  "Get support",
];

function sessionIds(user: string): string[] {
  return user
    .split("\n")
    .filter((l) => l.startsWith(SESSION_MARKER))
    .map((l) => l.slice(SESSION_MARKER.length).trim())
    .filter(Boolean);
}

/** Lines `- <id>: <label> — <description>` from the `<intents>` block, first id wins. */
function listedIntentIds(user: string): string[] {
  const block = user.match(/<intents>([\s\S]*?)<\/intents>/)?.[1] ?? "";
  return [...block.matchAll(/^- (\S+?): /gm)].map((m) => m[1]!);
}

/**
 * For the insights prompt (`<input>{json}</input>`): one card per input card, citing only numbers
 * copied from the input, so the output passes the no-invented-numbers check.
 */
function fakeBriefing(user: string): unknown {
  const json = user.match(/<input>([\s\S]*?)<\/input>/)?.[1];
  if (!json) return null;
  const input = JSON.parse(json) as { currentSessions: number; previousSessions: number; cards: Record<string, unknown>[] };
  return {
    headline: `${input.currentSessions} sessions this week against ${input.previousSessions} the week before`,
    cards: input.cards.map((c) => ({
      kind: c.kind,
      title: `Worth a look: ${String(c.kind).replace(/_/g, " ")}`,
      body: `Figures behind this change: ${Object.values(c)
        .filter((v): v is number => typeof v === "number")
        .join(", ")}.`,
    })),
  };
}

function defaultScript(tool: string, user: string): unknown {
  if (tool === "seed_intents") {
    return { intents: SEED_LABELS.map((label) => ({ label, description: `Sessions where users ${label.toLowerCase()}.` })) };
  }
  if (tool === "assign_intents") {
    const existing = listedIntentIds(user)[0];
    return {
      labels: sessionIds(user).map((session_id) => ({
        session_id,
        goal: "Get something done with the agent",
        ...(existing
          ? { intent_id: existing }
          : { new_intent: { label: "General assistance", description: "Sessions asking the agent for general help." } }),
        confidence: 0.8,
      })),
    };
  }
  if (tool === "write_briefing") {
    const briefing = fakeBriefing(user);
    if (briefing) return briefing;
    return {
      headline: "Activity looks steady this week",
      cards: [{ kind: "summary", title: "Overview", body: "Sessions and conversions are in line with the previous period." }],
    };
  }
  throw new Error(`fake claude has no script for tool ${tool}`);
}

/** Deterministic stand-in for Claude, for tests and `AI_FAKE=1`. `script` overrides the default per tool. */
export function createFakeIntentClaude(script?: FakeScript): FakeIntentClaude {
  const calls: FakeIntentClaude["calls"] = [];
  let n = 0;
  return {
    calls,
    messages: {
      async create(params) {
        const tool = params.tool_choice?.type === "tool" ? params.tool_choice.name : "";
        const first = params.messages[0]?.content;
        const user = typeof first === "string" ? first : (first ?? []).map((b) => (b.type === "text" ? b.text : "")).join("\n");
        calls.push({ tool, user });
        const input = script ? script(tool, defaultScript(tool, user)) : defaultScript(tool, user);
        return {
          id: `msg_fake_${++n}`,
          type: "message",
          role: "assistant",
          model: "fake",
          content: [{ type: "tool_use", id: `toolu_fake_${n}`, name: tool, input }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: Math.ceil(user.length / 4), output_tokens: 100 },
        } as unknown as Anthropic.Message;
      },
    },
  };
}
