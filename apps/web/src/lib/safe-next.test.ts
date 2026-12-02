import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps same-origin relative paths", () => {
    expect(safeNext("/projects")).toBe("/projects");
    expect(safeNext("/p/prj_1/sessions?range=7d#top")).toBe("/p/prj_1/sessions?range=7d#top");
  });

  it.each([
    undefined,
    null,
    "",
    "projects",
    "https://evil.example/",
    "//evil.example/x",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "/ok\nSet-Cookie: x",
  ])("falls back to /projects for %j", (input) => {
    expect(safeNext(input)).toBe("/projects");
  });

  it("takes the first value of a repeated param", () => {
    expect(safeNext(["/a", "/b"])).toBe("/a");
  });
});
