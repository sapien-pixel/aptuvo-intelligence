import { describe, expect, it } from "vitest";
import { commandItems, PAGES, sessionIdFromQuery } from "./command-items";

const base = "/p/prj_x";
const items = commandItems({
  base,
  projects: [
    { id: "prj_x", name: "Acme", isSample: false },
    { id: "prj_s", name: "Demo", isSample: true },
  ],
  intents: [{ id: "int_1", label: "Refund" }, { id: "a b", label: "Odd id" }],
});
const group = (g: string) => items.filter((i) => i.group === g);

describe("commandItems", () => {
  it("lists the nine pages in nav order", () => {
    expect(PAGES.map(([, l]) => l)).toEqual(["Home", "Overview", "Intents", "Funnels", "Retention", "Conversions", "Users", "Sessions", "Setup"]);
    expect(group("Pages").map((i) => i.label)).toEqual(PAGES.map(([, l]) => l));
    expect(group("Pages")[0]?.href).toBe(base);
    expect(group("Pages")[7]?.href).toBe(`${base}/sessions`);
  });

  it("links intents to the filtered sessions list, encoded", () => {
    expect(group("Intents")[0]?.href).toBe("/p/prj_x/sessions?intent=int_1");
    expect(group("Intents")[1]?.href).toBe("/p/prj_x/sessions?intent=a%20b");
  });

  it("links projects and marks the sample", () => {
    expect(group("Projects").map((i) => i.href)).toEqual(["/p/prj_x", "/p/prj_s"]);
    expect(group("Projects")[1]?.label.endsWith(" (sample)")).toBe(true);
    expect(group("Projects")[0]?.label).toBe("Acme");
  });

  it("has one toggle-theme action", () => {
    expect(group("Theme").map((i) => i.action)).toEqual(["toggle-theme"]);
  });
});

describe("commandItems signed out", () => {
  const out = commandItems({ base, projects: [], intents: [] });
  it("keeps every page and the theme toggle, with no project switcher", () => {
    expect(out.filter((i) => i.group === "Pages")).toHaveLength(PAGES.length);
    expect(out.filter((i) => i.group === "Theme")).toHaveLength(1);
    expect(out.some((i) => i.group === "Projects")).toBe(false);
  });
});

describe("sessionIdFromQuery", () => {
  const id = "0123456789abcdef";
  it("accepts a trimmed 16-hex id, any case, normalised to lowercase", () => {
    const r = sessionIdFromQuery(`  ${id.toUpperCase()}  `, base);
    expect(r?.href).toBe(`${base}/sessions/${id}`);
    expect(r?.label).toBe(`Open session ${id}`);
    expect(r?.group).toBe("Session");
  });
  it("rejects anything else", () => {
    for (const q of ["hello world", "", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg"]) {
      expect(sessionIdFromQuery(q, base)).toBeNull();
    }
  });
});
