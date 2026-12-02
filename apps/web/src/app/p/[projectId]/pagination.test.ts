import { describe, expect, it } from "vitest";
import { filterQuery } from "./filter-bar";
import { PAGE_SIZE, pageLinks, parseOffset } from "./pagination";

describe("pagination", () => {
  it("parseOffset reads a non-negative multiple of the page size, else 0", () => {
    expect(PAGE_SIZE).toBe(25);
    expect(parseOffset({})).toBe(0);
    expect(parseOffset({ offset: "50" })).toBe(50);
    expect(parseOffset({ offset: ["25", "50"] })).toBe(25);
    expect(parseOffset({ offset: "70" })).toBe(50);
    for (const bad of ["-50", "x", "1e9999", "", "2.5"]) expect(parseOffset({ offset: bad })).toBe(0);
    // ClickHouse reads OFFSET as UInt32: a larger one would fail the query, so it is page 1.
    expect(parseOffset({ offset: "9007199254740975" })).toBe(0);
    expect(parseOffset({ offset: "4294967296" })).toBe(0);
    expect(parseOffset({ offset: "4294967295" })).toBe(4294967275);
  });

  it("pageLinks keeps the filter query and moves by one page", () => {
    const q = filterQuery({ days: 7, client: "claude", synthetic: false, flag: "any", actor: "u 1" });
    expect(pageLinks(q, 0, true)).toEqual({ previous: null, next: `?${q}&offset=25` });
    expect(pageLinks(q, 25, true)).toEqual({ previous: `?${q}`, next: `?${q}&offset=50` });
    expect(pageLinks(q, 50, false)).toEqual({ previous: `?${q}&offset=25`, next: null });
    expect(pageLinks(q, 0, false)).toEqual({ previous: null, next: null });
  });

  it("filter links never carry the page, so changing a filter starts at page 1", () => {
    const q = filterQuery({ days: 30, client: "all", synthetic: true, anon: true, ...({ offset: 50 } as object) });
    expect(new URLSearchParams(q).has("offset")).toBe(false);
  });
});
