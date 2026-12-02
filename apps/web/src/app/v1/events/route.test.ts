import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { projects } from "@/server/db/schema";
import * as keys from "@/server/keys";
import { createProjectKey } from "@/server/keys";
import { __resetRateLimitsForTests } from "@/server/ingest/rate-limit";
import { OPTIONS, POST } from "./route";

let key: string;
beforeAll(async () => {
  const [p] = await getDb().insert(projects).values({ name: "route-test" }).returning();
  key = await createProjectKey(p.id);
});
beforeEach(() => {
  __resetRateLimitsForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const post = (headers: Record<string, string>, body: BodyInit | null = "{}", extra: object = {}) =>
  POST(new Request("http://x/v1/events", { method: "POST", headers, body, ...extra }));

describe("POST /v1/events", () => {
  it("returns 401 for an unknown key without reading the body", async () => {
    const body = new ReadableStream({
      pull() {
        throw new Error("body was read");
      },
    });
    const res = await post({ authorization: "Bearer nope" }, body, { duplex: "half" });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("returns 401 with no Authorization header", async () => {
    expect((await post({})).status).toBe(401);
  });

  it("returns 429 with Retry-After after 600 requests/min for one key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    const h = { authorization: `Bearer ${key}`, "x-forwarded-for": "9.9.9.9" };
    for (let i = 0; i < 600; i++) expect((await post(h)).status).toBe(400);
    const res = await post(h);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 429 after 1200 requests/min from one IP even with random keys", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    // No-op key lookup: the test exercises the IP limiter, not Postgres speed.
    vi.spyOn(keys, "resolveProjectKey").mockResolvedValue(null);
    for (let i = 0; i < 1200; i++) {
      const res = await post({ authorization: `Bearer k${i}`, "x-forwarded-for": "8.8.8.8, 1.1.1.1" });
      expect(res.status).toBe(401);
    }
    const res = await post({ authorization: "Bearer another", "x-forwarded-for": "8.8.8.8" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("returns 413 for a 5 MB chunked body without Content-Length, reading at most ~1 MB", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled >= 80) return c.close();
        pulled++;
        c.enqueue(new Uint8Array(65_536).fill(97));
      },
    });
    const res = await post({ authorization: `Bearer ${key}`, "x-forwarded-for": "7.7.7.7" }, body, {
      duplex: "half",
    });
    expect(res.status).toBe(413);
    expect(pulled * 65_536).toBeLessThan(2 * 1_048_576);
  });

  it("OPTIONS still returns the CORS preflight headers", () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
    expect(res.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
  });
});
