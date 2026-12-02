import { describe, expect, it } from "vitest";
import type { TimelineEvent } from "@/server/sessions/queries";
import { clientLabel, flagTags, formatDuration, showSessionNav, timelineRow } from "./view-model";

const ev = (o: Partial<TimelineEvent>): TimelineEvent => ({
  eventId: "e1",
  type: "tool_call",
  timestamp: "2026-01-01T00:00:00.000Z",
  toolName: null,
  intentHint: null,
  args: null,
  durationMs: null,
  isError: false,
  errorMessage: null,
  name: null,
  widgetId: null,
  action: null,
  properties: null,
  unknownTool: false,
  suspectFabricatedId: false,
  fabricatedArg: null,
  ...o,
});

describe("timelineRow", () => {
  it("uses the intent hint as the primary line", () => {
    expect(
      timelineRow(ev({ toolName: "search_trips", intentHint: "Find a weekend in Lisbon" })),
    ).toMatchObject({ primary: "Find a weekend in Lisbon", tag: "search_trips", tone: "tool" });
  });
  it("falls back to the tool name without a hint", () => {
    expect(timelineRow(ev({ toolName: "search_trips", durationMs: 1200 }))).toMatchObject({
      primary: "search_trips",
      tag: "search_trips",
      detail: "1s",
    });
  });
  it("marks errored calls with tone error and the error message as detail", () => {
    const r = timelineRow(ev({ toolName: "book", isError: true, durationMs: 38_000, errorMessage: "boom" }));
    expect(r.tone).toBe("error");
    expect(r.detail).toBe("38s · boom");
  });
  it("maps non-tool events", () => {
    expect(timelineRow(ev({ type: "session_start" }))).toMatchObject({ tone: "system", detail: "Session started" });
    expect(timelineRow(ev({ type: "identify" }))).toMatchObject({ tone: "system", detail: "Identified user" });
    expect(timelineRow(ev({ type: "track", name: "purchase" }))).toMatchObject({ tone: "conversion", primary: "purchase", tag: "track" });
  });
});

describe("timelineRow widget events", () => {
  it("renders widget_view as Opened <widget_id>", () => {
    expect(timelineRow(ev({ type: "widget_view", widgetId: "map" }))).toEqual({
      primary: "Opened map", tag: "widget_view", tone: "widget", detail: "",
    });
    expect(timelineRow(ev({ type: "widget_view", widgetId: "" })).primary).toBe("Opened app");
  });
  it("renders widget_action with compact properties", () => {
    expect(
      timelineRow(ev({ type: "widget_action", widgetId: "map", action: "select_trip", properties: '{"id":"t1","n":2,"x":{"a":1},"extra":"dropped"}' })),
    ).toEqual({ primary: "select_trip", tag: "widget_action", tone: "widget", detail: 'id: t1 · n: 2 · x: {"a":1}' });
  });
  it("truncates long values to 40 chars and handles empty/invalid properties", () => {
    const long = "y".repeat(60);
    expect(timelineRow(ev({ type: "widget_action", action: "a", properties: JSON.stringify({ k: long }) })).detail).toBe(`k: ${"y".repeat(40)}`);
    expect(timelineRow(ev({ type: "widget_action", action: "a", properties: "{}" })).detail).toBe("");
    expect(timelineRow(ev({ type: "widget_action", action: "a", properties: null })).detail).toBe("");
    expect(timelineRow(ev({ type: "widget_action", action: "a", properties: "nope" })).detail).toBe("");
  });
});

describe("formatDuration", () => {
  it.each([
    [38_000, "38s"],
    [372_000, "6m 12s"],
    [3_720_000, "1h 02m"],
  ])("formatDuration(%i) = %s", (ms, out) => {
    expect(formatDuration(ms)).toBe(out);
  });
});

describe("clientLabel", () => {
  it("labels clients", () => {
    expect(clientLabel("chatgpt")).toBe("ChatGPT");
    expect(clientLabel("claude")).toBe("Claude");
    expect(clientLabel("other")).toBe("Other");
  });
});

describe("flagTags", () => {
  it("returns no tags for an unflagged call", () => {
    expect(flagTags(ev({}))).toEqual([]);
  });
  it("tags unknown tools and suspected made-up IDs with the argument name and tooltip", () => {
    expect(flagTags(ev({ unknownTool: true }))).toEqual([{ label: "Unknown tool" }]);
    expect(flagTags(ev({ suspectFabricatedId: true, fabricatedArg: "trip_id" }))).toEqual([
      {
        label: "Suspected made-up ID (trip_id)",
        title:
          "An ID the agent used that never appeared earlier in this session. Best-effort: IDs a user brings from a past session are flagged too.",
      },
    ]);
    expect(flagTags(ev({ suspectFabricatedId: true }))[0].label).toBe("Suspected made-up ID");
  });
});

describe("showSessionNav", () => {
  it("view-model hides both prev/next links when the actor has no other session", () => {
    expect(showSessionNav({ previousId: null, nextId: null })).toBe(false);
    expect(showSessionNav({ previousId: "a", nextId: null })).toBe(true);
    expect(showSessionNav({ previousId: null, nextId: "b" })).toBe(true);
  });
});
