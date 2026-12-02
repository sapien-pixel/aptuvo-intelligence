import type Anthropic from "@anthropic-ai/sdk";
import { DESTINATIONS } from "demo-app";
import type { ClaudeLike } from "./agent.js";

/**
 * Scripted stand-in for Claude, used by tests, `--dry-run` and `SIM_FAKE_CLAUDE=1`. It reads the
 * conversation so far and plays a plausible assistant: search → details → (save if the user asked
 * to save) → summary. Token usage is a fixed, growing amount per turn.
 */
export function createFakeClaude(): ClaudeLike {
  let n = 0;
  return {
    messages: {
      async create(params) {
        const turn = params.messages.filter((m) => m.role === "assistant").length;
        const request = firstUserText(params.messages);
        const destination = DESTINATIONS.find((d) => request.includes(d.name))?.name ?? "Lisbon";
        const travelers = partySize(request);
        const intent = request.split(/(?<=[.?!])\s/)[0]!.slice(0, 80);
        const tripId = toolResultText(params.messages).match(/tp_[a-z]{3}_\d/)?.[0];
        const wantsSave = /\bsave\b/i.test(request);
        const usage = { input_tokens: 800 + 350 * turn, output_tokens: 90 + 10 * turn };

        const tool = (name: string, input: Record<string, unknown>) =>
          reply("tool_use", [{ type: "tool_use", id: `toolu_fake_${++n}`, name, input: { ...input, intent } }], usage);
        const done = (text: string) => reply("end_turn", [{ type: "text", text }], usage);

        if (turn === 0) return tool("search_trips", { destination, travelers });
        if (turn === 1) return tripId ? tool("get_trip_details", { trip_id: tripId, travelers }) : done(`No trips found for ${destination}.`);
        if (turn === 2 && wantsSave && tripId) return tool("save_itinerary", { trip_id: tripId, travelers });
        return done(`Found a ${destination} trip for ${travelers}${wantsSave ? " and saved it" : ""}.`);
      },
    },
  };
}

function reply(stop: Anthropic.StopReason, content: unknown[], usage: { input_tokens: number; output_tokens: number }): Anthropic.Message {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: "fake",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  } as unknown as Anthropic.Message;
}

function firstUserText(messages: Anthropic.MessageParam[]): string {
  const c = messages[0]?.content;
  if (typeof c === "string") return c;
  return (c ?? []).map((b) => (b.type === "text" ? b.text : "")).join(" ");
}

/** All tool results so far, oldest first (the first trip id comes from search_trips). */
function toolResultText(messages: Anthropic.MessageParam[]): string {
  const out: string[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type !== "tool_result") continue;
      out.push(typeof b.content === "string" ? b.content : (b.content ?? []).map((x) => (x.type === "text" ? x.text : "")).join(" "));
    }
  }
  return out.join("\n");
}

function partySize(text: string): number {
  if (/just me/i.test(text)) return 1;
  const m = text.match(/(\d+) of us/);
  return m ? Number(m[1]) : 2;
}
