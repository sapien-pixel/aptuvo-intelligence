import { describe, expect, it } from "vitest";
import type { Intent } from "../intents/store";
import { filterParams, parseFilters, withIntent } from "./filters";

const now = new Date("2026-11-27T10:30:00Z");

describe("parseFilters", () => {
  it("parseFilters defaults to 30 days, all clients, synthetic on; rejects junk to defaults", () => {
    const d = parseFilters("prj_1", {}, now);
    expect(d).toEqual({
      projectId: "prj_1",
      days: 30,
      client: "all",
      includeSynthetic: true,
      // The last 30 UTC days including today: from midnight 29 days ago up to now.
      from: new Date("2026-10-29T00:00:00Z"),
      to: now,
    });

    const junk = parseFilters("prj_1", { days: "365", client: "netscape", synthetic: "yes" }, now);
    expect(junk).toMatchObject({ days: 30, client: "all", includeSynthetic: true });

    const set = parseFilters("prj_1", { days: ["7", "90"], client: "chatgpt", synthetic: "0" }, now);
    expect(set).toMatchObject({
      days: 7,
      client: "chatgpt",
      includeSynthetic: false,
      from: new Date("2026-11-21T00:00:00Z"),
    });
    expect(parseFilters("prj_1", { days: "90" }, now).days).toBe(90);
  });

  it("filterParams maps filters to query parameters", () => {
    const f = parseFilters("prj_1", { days: "7", client: "claude", synthetic: "0" }, now);
    expect(filterParams(f)).toEqual({
      projectId: "prj_1",
      fromMs: Date.parse("2026-11-21T00:00:00Z"),
      toMs: now.getTime(),
      client: "claude",
      includeSynthetic: false,
      intentIds: [],
    });
    expect(filterParams({ ...f, intentIds: ["a", "b"] }).intentIds).toEqual(["a", "b"]);
  });

  it("parseFilters keeps a raw intent param and withIntent expands merged sources", () => {
    const intent = (id: string, mergedInto: string | null = null): Intent => ({
      id,
      label: id,
      description: "",
      mergedInto,
      createdBy: "claude",
    });
    const all = [intent("A", "B"), intent("B"), intent("C")];
    expect(parseFilters("prj_1", {}, now).intent).toBeUndefined();
    const f = parseFilters("prj_1", { intent: "B" }, now);
    expect(f.intent).toBe("B");
    expect(withIntent(f, all).intentIds).toEqual(["B", "A"]);
    // A bookmarked merged source filters by the final target's whole group.
    expect(withIntent(parseFilters("prj_1", { intent: "A" }, now), all).intentIds).toEqual(["B", "A"]);
    expect(withIntent(parseFilters("prj_1", { intent: "C" }, now), all).intentIds).toEqual(["C"]);
    // Unknown ids filter to themselves (no rows, no error); no param means no filter.
    expect(withIntent(parseFilters("prj_1", { intent: "zzz" }, now), all).intentIds).toEqual(["zzz"]);
    expect(withIntent(parseFilters("prj_1", {}, now), all).intentIds).toEqual([]);
  });
});
