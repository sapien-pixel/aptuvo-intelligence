import { describe, expect, it } from "vitest";
import { filterHrefs } from "./filter-bar";

describe("filterHrefs", () => {
  it("every href keeps the page-specific params and changes one global param", () => {
    const h = filterHrefs({ days: 30, client: "all", synthetic: true, intent: "int_1", flag: "any", actor: "u1", tool: "search", anon: true });
    for (const href of [h.range[7], h.client.claude, h.synthetic, h.flag.unknown_tool])
      for (const p of ["intent=int_1", "actor=u1", "tool=search", "anon=1"]) expect(href).toContain(p);
    expect(h.range[7]).toContain("days=7");
    expect(h.synthetic).toContain("synthetic=0");
    expect(h.client.claude).toContain("client=claude");
    expect(h.flag.unknown_tool).toContain("flag=unknown_tool");
  });
});
