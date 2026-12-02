import { describe, expect, it } from "vitest";
import { isPublicDemoPath, SAMPLE_PROJECT_ID } from "./public";

describe("isPublicDemoPath", () => {
  it("is the fixed sample id", () => {
    expect(SAMPLE_PROJECT_ID).toBe("prj_sample");
  });

  it("matches the sample project and its subpages", () => {
    expect(isPublicDemoPath("/p/prj_sample")).toBe(true);
    expect(isPublicDemoPath("/p/prj_sample/")).toBe(true);
    expect(isPublicDemoPath("/p/prj_sample/sessions/abc")).toBe(true);
  });

  it("rejects other projects, look-alike ids and other routes", () => {
    expect(isPublicDemoPath("/p/prj_sampleX")).toBe(false);
    expect(isPublicDemoPath("/p/prj_other")).toBe(false);
    expect(isPublicDemoPath("/p/prj_sample_2/sessions")).toBe(false);
    expect(isPublicDemoPath("/projects")).toBe(false);
    expect(isPublicDemoPath("/x/p/prj_sample")).toBe(false);
    expect(isPublicDemoPath("")).toBe(false);
  });

  it("normalises dot segments before matching", () => {
    expect(isPublicDemoPath("/p/prj_sample/../prj_other")).toBe(false);
    expect(isPublicDemoPath("/p/prj_sample/%2e%2e/prj_other")).toBe(false);
    expect(isPublicDemoPath("/p/prj_sample/./sessions")).toBe(true);
    expect(isPublicDemoPath("/p/prj_other/../prj_sample")).toBe(true);
  });

  it("rejects paths that do not start with exactly one slash", () => {
    expect(isPublicDemoPath("//x/p/prj_sample")).toBe(false);
    expect(isPublicDemoPath("\\\\x/p/prj_sample")).toBe(false);
    expect(isPublicDemoPath("\\p\\prj_sample")).toBe(false);
    expect(isPublicDemoPath("p/prj_sample")).toBe(false);
  });
});
