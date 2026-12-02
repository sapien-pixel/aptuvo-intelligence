import type { ClientKind } from "@tributary/schema";
import type { TimelineEvent } from "@/server/sessions/queries";

export type Tone = "tool" | "error" | "widget" | "conversion" | "system";

import { formatDuration } from "@/lib/format";

export { formatDuration };

export function clientLabel(kind: ClientKind): "ChatGPT" | "Claude" | "Other" {
  return kind === "chatgpt" ? "ChatGPT" : kind === "claude" ? "Claude" : "Other";
}

function compactProperties(json: string | null): string {
  if (!json) return "";
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch {
    return "";
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  return Object.entries(obj as Record<string, unknown>)
    .slice(0, 3)
    .map(([k, v]) => {
      const text = typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
      return `${k}: ${text.slice(0, 40)}`;
    })
    .join(" · ");
}

export const UNKNOWN_TOOL_LABEL = "Unknown tool";
export const FABRICATED_LABEL = "Suspected made-up ID";
export const FABRICATED_TOOLTIP =
  "An ID the agent used that never appeared earlier in this session. Best-effort: IDs a user brings from a past session are flagged too.";

/** Red tags for a flagged tool call; `title` is the tooltip text, when there is one. */
export function flagTags(e: TimelineEvent): { label: string; title?: string }[] {
  const tags: { label: string; title?: string }[] = [];
  if (e.unknownTool) tags.push({ label: UNKNOWN_TOOL_LABEL });
  if (e.suspectFabricatedId) {
    tags.push({
      label: e.fabricatedArg ? `${FABRICATED_LABEL} (${e.fabricatedArg})` : FABRICATED_LABEL,
      title: FABRICATED_TOOLTIP,
    });
  }
  return tags;
}

/** Whether to show the previous/next navigation at all: not when the actor has no other session. */
export function showSessionNav(adj: { previousId: string | null; nextId: string | null }): boolean {
  return adj.previousId !== null || adj.nextId !== null;
}

export function timelineRow(e: TimelineEvent): {
  primary: string;
  tag: string;
  tone: Tone;
  detail: string;
} {
  switch (e.type) {
    case "tool_call": {
      const tool = e.toolName ?? "tool_call";
      const parts: string[] = [];
      if (e.durationMs !== null) parts.push(formatDuration(e.durationMs));
      if (e.isError && e.errorMessage) parts.push(e.errorMessage);
      return {
        primary: e.intentHint || tool,
        tag: tool,
        tone: e.isError ? "error" : "tool",
        detail: parts.join(" · "),
      };
    }
    case "session_start":
      return { primary: "Session start", tag: e.type, tone: "system", detail: "Session started" };
    case "identify":
      return { primary: "Identify", tag: e.type, tone: "system", detail: "Identified user" };
    case "track":
      return { primary: e.name ?? "track", tag: e.type, tone: "conversion", detail: "" };
    case "widget_view":
      return { primary: `Opened ${e.widgetId || "app"}`, tag: e.type, tone: "widget", detail: "" };
    case "widget_action":
      return {
        primary: e.action || "widget_action",
        tag: e.type,
        tone: "widget",
        detail: compactProperties(e.properties),
      };
    default:
      return { primary: e.name ?? e.type, tag: e.type, tone: "widget", detail: "" };
  }
}
