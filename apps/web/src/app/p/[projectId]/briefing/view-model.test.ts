import { describe, expect, it } from "vitest";
import type { BriefingPayload } from "../../../../server/insights/write";
import { briefingViewModel, cardHeading, cardLinkText, visibleNote, WRITING_NOTE } from "./view-model";

const now = new Date("2026-11-28T12:00:00Z");
const payload = (o: Partial<BriefingPayload> = {}): BriefingPayload => ({
  headline: "Sessions grew 12% to 214.",
  cards: [{ kind: "intent_growth", title: "Fastest-growing", body: "Up 41%.", href: "/intents" }],
  currentSessions: 214,
  previousSessions: 190,
  state: "ok",
  ...o,
});

describe("briefing view model", () => {
  it("shows the early-state copy when state is too_little_data", () => {
    const vm = briefingViewModel(
      { payload: payload({ state: "too_little_data", cards: [] }), writtenBy: "template", createdAt: now },
      now,
    );
    expect(vm.showEarlyState).toBe(true);
    expect(vm.headline).toBeNull();
    expect(vm.cards).toEqual([]);
    expect(vm.note).toBe("Insights appear once there are two weeks of activity.");
  });

  it("shows the headline and the no-changes line for no_changes", () => {
    const vm = briefingViewModel(
      { payload: payload({ state: "no_changes", cards: [] }), writtenBy: "claude", createdAt: now },
      now,
    );
    expect(vm.headline).toBe("Sessions grew 12% to 214.");
    expect(vm.showEarlyState).toBe(false);
    expect(vm.note).toBe("No big changes compared with the previous 7 days.");
  });

  it("footer says when and whether Claude or templates wrote the cards", () => {
    const at = (ms: number) => new Date(now.getTime() - ms);
    const f = (writtenBy: "claude" | "template", ms: number) =>
      briefingViewModel({ payload: payload(), writtenBy, createdAt: at(ms) }, now).footer;
    expect(f("claude", 2 * 3_600_000)).toBe("Written 2 hours ago by Claude");
    expect(f("template", 60 * 60_000)).toBe("Written 1 hour ago from templates");
    expect(f("claude", 5 * 60_000)).toBe("Written 5 minutes ago by Claude");
    expect(f("claude", 10_000)).toBe("Written just now by Claude");
    expect(f("claude", 3 * 86_400_000)).toBe("Written 3 days ago by Claude");
  });

  it("returns an empty model without insights, telling the reader to refresh shortly", () => {
    expect(briefingViewModel(null, now)).toEqual({
      headline: null,
      cards: [],
      footer: "",
      showEarlyState: false,
      note: WRITING_NOTE,
    });
    expect(WRITING_NOTE).toBe("Refresh in a moment to see it.");
  });

  it("heads each card by its kind and direction, neutral for stored cards without a direction", () => {
    type Card = BriefingPayload["cards"][number];
    const h = (kind: Card["kind"], direction?: Card["direction"]) =>
      cardHeading({ kind, direction, title: "t", body: "b", href: "/intents" });
    expect(h("intent_growth", "up")).toEqual({ label: "Fastest-growing intent", tone: "good" });
    expect(h("intent_growth", "down")).toEqual({ label: "Shrinking intent", tone: "bad" });
    expect(h("intent_growth")).toEqual({ label: "Intent trend", tone: "neutral" });
    expect(h("funnel_dropoff", "down")).toEqual({ label: "Biggest drop-off", tone: "bad" });
    expect(h("funnel_dropoff", "up")).toEqual({ label: "Funnel improving", tone: "good" });
    expect(h("funnel_dropoff")).toEqual({ label: "Funnel change", tone: "neutral" });
    expect(h("client_difference", "up")).toEqual({ label: "Client difference", tone: "neutral" });
    expect(h("new_intent", "up")).toEqual({ label: "New intent", tone: "good" });
    expect(h("new_intent")).toEqual({ label: "New intent", tone: "good" });
  });

  it("names each card link by its target", () => {
    expect(cardLinkText("/intents")).toBe("See intents →");
    expect(cardLinkText("/funnels/fnl_1")).toBe("See funnel →");
    expect(cardLinkText("/conversions")).toBe("See conversions →");
    expect(cardLinkText("/sessions")).toBe("See sessions →");
  });
});

describe("visibleNote", () => {
  it("tells read-only viewers the Briefing is written daily instead of to refresh", () => {
    expect(visibleNote(WRITING_NOTE, false)).toBe("The Briefing is written daily.");
    expect(visibleNote(WRITING_NOTE, true)).toBe(WRITING_NOTE);
    expect(visibleNote("Other", false)).toBe("Other");
    expect(visibleNote(null, false)).toBeNull();
  });
});
