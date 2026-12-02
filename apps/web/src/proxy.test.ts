import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, proxyWith } from "./proxy";
import { __resetRateLimitsForTests, checkRateLimit } from "./server/ingest/rate-limit";

const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

describe("proxy matcher", () => {
  it.each(["/projects", "/projects/new", "/projects/a/b", "/p/prj_1", "/p/prj_1/setup"])(
    "guards %s",
    (path) => expect(matches(path)).toBe(true),
  );

  it.each(["/", "/sign-in", "/api/auth/session", "/v1/events"])("leaves %s alone", (path) =>
    expect(matches(path)).toBe(false),
  );
});

const ok = { ok: true } as const;
const allow = () => Promise.resolve(ok);
const req = (path: string, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost:3000${path}`, { headers });
const session = { cookie: "better-auth.session_token=abc" };

describe("proxy", () => {
  it("lets signed-out visitors into the sample, noindex", async () => {
    const res = await proxyWith({ check: allow })(req("/p/prj_sample/sessions"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("redirects signed-out visitors from other projects, keeping the query", async () => {
    const check = vi.fn(allow);
    const res = await proxyWith({ check })(req("/p/prj_other?days=30"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname + new URL(res.headers.get("location")!).search).toBe(
      "/sign-in?next=%2Fp%2Fprj_other%3Fdays%3D30",
    );
    expect(check).not.toHaveBeenCalled();
  });

  it("redirects with a plain next for a bare path", async () => {
    const res = await proxyWith({ check: allow })(req("/p/prj_other"));
    expect(new URL(res.headers.get("location")!).search).toBe("?next=%2Fp%2Fprj_other");
  });

  it("lets a session through with noindex on /p", async () => {
    const res = await proxyWith({ check: allow })(req("/p/prj_other", session));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("does not add noindex outside /p", async () => {
    const res = await proxyWith({ check: allow })(req("/projects", session));
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("answers 429 with Retry-After when the demo limit is hit", async () => {
    const check = vi.fn(() => Promise.resolve({ ok: false, retryAfterSec: 17 } as const));
    const res = await proxyWith({ check })(req("/p/prj_sample", { "x-forwarded-for": "9.9.9.9, 10.0.0.1" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("17");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(check).toHaveBeenCalledWith("demo-ip", "9.9.9.9");
  });

  it("limits the sample whatever cookie is sent: presence proves nothing", async () => {
    __resetRateLimitsForTests();
    const proxy = proxyWith({ check: (kind, id) => checkRateLimit(kind, id, { upstash: null, now: () => 1 }) });
    const fake = { cookie: "better-auth.session_token=x.y", "x-forwarded-for": "9.9.9.9" };
    for (let i = 0; i < 120; i++) expect((await proxy(req("/p/prj_sample/setup", fake))).status).toBe(200);
    const res = await proxy(req("/p/prj_sample/setup", fake));
    expect(res.status).toBe(429);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it.each(["/p/prj_other", "/p/prj_other/setup", "/p/prj_sample2", "/projects"])(
    "never rate limits %s with a cookie",
    async (path) => {
      const check = vi.fn(() => Promise.resolve({ ok: false, retryAfterSec: 1 } as const));
      const res = await proxyWith({ check })(req(path, session));
      expect(res.status).toBe(200);
      expect(check).not.toHaveBeenCalled();
    },
  );

  it("lets a cookie holder under the limit into the sample", async () => {
    const check = vi.fn(allow);
    const res = await proxyWith({ check })(req("/p/prj_sample", session));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(check).toHaveBeenCalledOnce();
  });

  it("fails open when the limiter throws", async () => {
    const check = vi.fn(() => Promise.reject(new Error("down")));
    const res = await proxyWith({ check })(req("/p/prj_sample"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  // Next decodes the project id, so an encoded spelling would open the sample past the limiter.
  it.each([
    "/p/%70rj_sample/setup",
    "/p/%70rj_sample",
    "/p/prj%5Fsample/users?days=7",
    "/p/%2570rj_sample",
    "/p/%2Fprj_sample",
    "/p/prj_sample%2Fsetup",
    "/p/prj_sample%00/setup",
    "/p/%zzprj_sample",
    "/p//%70rj_sample",
    "/p/x/../%70rj_sample/setup",
    "/p/%70rj_other/setup",
  ])("answers 404 for an encoded project id, cookie or not: %s", async (path) => {
    const check = vi.fn(allow);
    for (const headers of [session, {}]) {
      const res = await proxyWith({ check })(req(path, headers));
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
    expect(check).not.toHaveBeenCalled();
  });

  it.each(["/p/prj_other/sessions/a%20b", "/p/prj_other?next=%2Fp", "/p/prj_V1StGXR8_Z5jdHi6B-myT/setup"])(
    "leaves %s alone: the id itself is not encoded",
    async (path) => expect((await proxyWith({ check: allow })(req(path, session))).status).toBe(200),
  );

  it("limits the sample when only a later segment is encoded", async () => {
    const check = vi.fn(allow);
    expect((await proxyWith({ check })(req("/p/prj_sample/sessions/a%20b", session))).status).toBe(200);
    expect(check).toHaveBeenCalledOnce();
  });
});
