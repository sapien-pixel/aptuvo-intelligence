import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimitsForTests, checkRateLimit } from "./rate-limit";

// Auto-detected Upstash: env supplies credentials only in the tests that set them,
// and the Redis client can be made to throw on construction or never answer.
const fake = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  throwOnConstruct: false,
}));
vi.mock("../env", () => ({ env: () => fake.env }));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor() {
      if (fake.throwOnConstruct) throw new Error("bad Upstash URL");
    }
    evalsha() {
      return new Promise(() => {});
    }
    eval() {
      return new Promise(() => {});
    }
  },
}));

beforeEach(() => {
  __resetRateLimitsForTests();
  fake.env = {};
  fake.throwOnConstruct = false;
});

describe("memory limiter", () => {
  it("allows 1200/min per ip then blocks with whole-second retryAfter >= 1", async () => {
    let t = 1_000_000;
    const deps = { now: () => t, upstash: null };
    for (let i = 0; i < 1200; i++) {
      expect(await checkRateLimit("ip", "1.1.1.1", deps)).toEqual({ ok: true });
      t += 10;
    }
    const r = await checkRateLimit("ip", "1.1.1.1", deps);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Number.isInteger(r.retryAfterSec)).toBe(true);
      expect(r.retryAfterSec).toBeGreaterThanOrEqual(1);
      expect(r.retryAfterSec).toBeLessThanOrEqual(60);
    }
    expect(await checkRateLimit("ip", "2.2.2.2", deps)).toEqual({ ok: true });
  });

  it("allows 600/min per key and recovers after the window slides", async () => {
    let t = 5_000;
    const deps = { now: () => t, upstash: null };
    for (let i = 0; i < 600; i++) await checkRateLimit("key", "k", deps);
    expect((await checkRateLimit("key", "k", deps)).ok).toBe(false);
    t += 60_001;
    expect((await checkRateLimit("key", "k", deps)).ok).toBe(true);
  });

  it("keeps ip and key namespaces separate", async () => {
    const deps = { now: () => 1, upstash: null };
    for (let i = 0; i < 600; i++) await checkRateLimit("key", "x", deps);
    expect((await checkRateLimit("key", "x", deps)).ok).toBe(false);
    expect((await checkRateLimit("ip", "x", deps)).ok).toBe(true);
  });

  it("bounds tracked ids at 50 000", async () => {
    const deps = { now: () => 1, upstash: null };
    for (let i = 0; i < 50_001; i++) await checkRateLimit("ip", `id${i}`, deps);
    const { memoryTrackedIds } = await import("./rate-limit");
    expect(memoryTrackedIds()).toBe(50_000);
  });
});

describe("upstash limiter", () => {
  it("blocks when the limiter says no, with retryAfter from reset", async () => {
    const upstash = { limit: vi.fn().mockResolvedValue({ success: false, reset: 10_500 }) };
    const r = await checkRateLimit("key", "k", { now: () => 10_000, upstash });
    expect(r).toEqual({ ok: false, retryAfterSec: 1 });
    expect(upstash.limit).toHaveBeenCalledWith("key", "k");
  });

  it("fails open when the client throws, warning at most once per 60s", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const upstash = { limit: vi.fn().mockRejectedValue(new Error("down")) };
    let t = 1_000;
    const deps = { now: () => t, upstash };
    expect(await checkRateLimit("ip", "a", deps)).toEqual({ ok: true });
    expect(await checkRateLimit("ip", "a", deps)).toEqual({ ok: true });
    expect(warn).toHaveBeenCalledTimes(1);
    t += 60_001;
    await checkRateLimit("ip", "a", deps);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("auto-detected upstash", () => {
  const creds = { UPSTASH_REDIS_REST_URL: "https://x.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" };

  it("falls back to the memory limiter when the client cannot be constructed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.env = creds;
    fake.throwOnConstruct = true;
    const deps = { now: () => 1 };
    await expect(checkRateLimit("ip", "a", deps)).resolves.toEqual({ ok: true });
    await expect(checkRateLimit("ip", "a", deps)).resolves.toEqual({ ok: true });
    expect(warn).toHaveBeenCalledTimes(1);
    // Memory limiter is in effect: the per-key limit still applies.
    for (let i = 0; i < 600; i++) await checkRateLimit("key", "k", deps);
    expect((await checkRateLimit("key", "k", deps)).ok).toBe(false);
    warn.mockRestore();
  });

  it("allows the request within ~500 ms when Upstash never answers", async () => {
    fake.env = creds;
    const started = Date.now();
    await expect(checkRateLimit("ip", "slow")).resolves.toEqual({ ok: true });
    expect(Date.now() - started).toBeLessThan(1000);
  }, 1500);
});

describe("demo-ip", () => {
  it("allows 120 calls a minute and refuses the 121st", async () => {
    const now = () => 1_000;
    for (let i = 0; i < 120; i++) {
      expect(await checkRateLimit("demo-ip", "1.2.3.4", { upstash: null, now })).toEqual({ ok: true });
    }
    const r = await checkRateLimit("demo-ip", "1.2.3.4", { upstash: null, now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.retryAfterSec).toBeGreaterThan(0);
  });
});
