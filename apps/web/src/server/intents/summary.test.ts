import { describe, expect, it } from "vitest";
import { ev, newProject, toolCall, track } from "../analytics/test-fixtures";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { buildSummaries } from "./summary";

const at = (hhmmss: string) => `2026-11-20T${hhmmss}Z`;

async function onlySessionId(projectId: string) {
  const [s] = await run<{ session_id: string }>(`WITH ${SESSIONS_CTE} SELECT session_id FROM sessions`, { projectId });
  return s!.session_id;
}

describe("buildSummaries", () => {
  it("includes tool names, intent hints, truncated args, widget actions and track events in order", async () => {
    const { projectId, ingest } = await newProject();
    const u = { user_id: "u1", client: "claude" };
    await ingest([
      ev({ ...u, type: "session_start", timestamp: at("10:00:00") }),
      toolCall({
        ...u,
        tool_name: "search_flights",
        intent_hint: "find a cheap flight",
        args: JSON.stringify({ from: "LIS", to: "x".repeat(60), pax: 2 }),
        timestamp: at("10:00:10"),
      }),
      ev({ ...u, type: "widget_action", widget_id: "card", action: "save", properties: {}, timestamp: at("10:01:00") }),
      track({ ...u, name: "signed_up", timestamp: at("10:02:00") }),
      toolCall({
        ...u,
        tool_name: "book",
        args: "{}",
        is_error: true,
        error_message: "nope",
        timestamp: at("10:04:12"),
      }),
    ]);
    const id = await onlySessionId(projectId);
    const summary = (await buildSummaries(projectId, [id], 1500)).get(id);
    expect(summary).toBe(
      [
        "claude · 4m 12s",
        `search_flights — "find a cheap flight" — from=LIS, to=${"x".repeat(39)}…, pax=2`,
        "widget card: save",
        "track: signed_up",
        "book [error]",
      ].join("\n"),
    );
  });

  it("never exceeds maxChars even with a 50 KB argument", async () => {
    const { projectId, ingest } = await newProject();
    const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`k${i}`, "v".repeat(25)]));
    await ingest([
      toolCall({ args: JSON.stringify(many), timestamp: at("10:00:00") }),
      toolCall({ args: JSON.stringify({ blob: "z".repeat(50_000) }), timestamp: at("10:00:01") }),
    ]);
    const id = await onlySessionId(projectId);
    const summary = (await buildSummaries(projectId, [id], 600)).get(id)!;
    expect(summary.length).toBeLessThanOrEqual(600);
    expect(summary.endsWith("…")).toBe(true);
    expect(summary.startsWith("claude · ")).toBe(true);
  });
});
