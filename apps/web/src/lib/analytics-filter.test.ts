import { describe, expect, it } from "vitest";
import { filterAnalyticsUrl } from "./analytics-filter";

const f = (path: string) => filterAnalyticsUrl(`https://x.test${path}`);

describe("filterAnalyticsUrl", () => {
  it("drops query strings and hashes from kept pages", () => {
    expect(f("/?utm=a")).toBe("https://x.test/");
    expect(f("/projects?x=1")).toBe("https://x.test/projects");
    expect(f("/privacy#top")).toBe("https://x.test/privacy");
    expect(f("/p/prj_sample/sessions?days=7")).toBe("https://x.test/p/prj_sample/sessions");
  });

  it("keeps the sign-in pages and the demo, including its session ids", () => {
    expect(f("/sign-in")).toBe("https://x.test/sign-in");
    expect(f("/sign-in/check-email")).toBe("https://x.test/sign-in/check-email");
    expect(f("/p/prj_sample")).toBe("https://x.test/p/prj_sample");
    expect(f("/p/prj_sample/sessions/ses_1?days=30")).toBe("https://x.test/p/prj_sample/sessions/ses_1");
  });

  it("strips the private address a sign-in redirect carries in its query", () => {
    const out = f("/sign-in?next=/p/prj_private/intents%3Fdays%3D7");
    expect(out).toBe("https://x.test/sign-in");
    expect(out).not.toContain("prj_private");
  });

  it("drops every other project path", () => {
    for (const p of ["/p/prj_abc/intents", "/p/prj_abc", "/p", "/p/", "/p/prj_sample2", "/p/prj_sample/../prj_abc", "/p/prj_sample/%2e%2e/prj_abc", "/p/prj%5Fsample"]) {
      expect(f(p)).toBeNull();
    }
  });

  it("drops paths outside the keep list", () => {
    for (const p of ["/projects/new", "/projects/prj_abc", "/api/auth/session", "/v1/events", "/privacy/x", "/sign-inx", "/sign-in/prj_private", "/sign-in/check-email/x"]) {
      expect(f(p)).toBeNull();
    }
  });

  it("keeps the port, ignores userinfo, and is case-sensitive", () => {
    expect(filterAnalyticsUrl("http://localhost:3000/privacy?a=1")).toBe("http://localhost:3000/privacy");
    expect(filterAnalyticsUrl("https://user:pw@x.test/privacy")).toBe("https://x.test/privacy");
    expect(f("/PRIVACY")).toBeNull();
    expect(f("/P/prj_sample")).toBeNull();
    expect(f("//p/prj_sample")).toBeNull();
    expect(f("/\\p/prj_sample")).toBeNull();
  });

  it("requires http or https", () => {
    for (const u of ["file:///privacy", "data:text/plain,/privacy", "ftp://x.test/privacy", "javascript:/privacy"]) {
      expect(filterAnalyticsUrl(u)).toBeNull();
    }
  });

  it("drops URLs it cannot parse", () => {
    expect(filterAnalyticsUrl("not a url")).toBeNull();
    expect(filterAnalyticsUrl("")).toBeNull();
  });
});
