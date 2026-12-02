import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env } from "../env";

export type RateKind = "ip" | "key" | "email" | "magic-ip" | "demo-ip";
export type RateResult = { ok: true } | { ok: false; retryAfterSec: number };

export type UpstashLike = {
  limit(kind: RateKind, id: string): Promise<{ success: boolean; reset: number }>;
};
export type RateLimitDeps = {
  now?: () => number;
  // null forces the in-memory limiter; undefined auto-detects from env.
  upstash?: UpstashLike | null;
};

// Ingest and public-demo limits are per minute; magic-link sign-in limits are per hour.
const LIMITS: Record<RateKind, number> = { ip: 1200, key: 600, email: 5, "magic-ip": 20, "demo-ip": 120 };
const WINDOWS: Record<RateKind, { ms: number; label: "60 s" | "1 h" }> = {
  ip: { ms: 60_000, label: "60 s" },
  key: { ms: 60_000, label: "60 s" },
  email: { ms: 3_600_000, label: "1 h" },
  "magic-ip": { ms: 3_600_000, label: "1 h" },
  "demo-ip": { ms: 60_000, label: "60 s" },
};
const MAX_TRACKED_IDS = 50_000;
const WARN_EVERY_MS = 60_000;

// Sliding-window log per id. Map iterates in insertion order; touched ids are
// re-inserted, so the first entry is the least recently used.
const hits = new Map<string, number[]>();
let lastWarn = -Infinity;
let upstashSingleton: UpstashLike | null | undefined;

export function __resetRateLimitsForTests(): void {
  hits.clear();
  lastWarn = -Infinity;
  upstashSingleton = undefined;
}

export function memoryTrackedIds(): number {
  return hits.size;
}

const retrySeconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

function memoryCheck(kind: RateKind, id: string, now: number): RateResult {
  const k = `${kind}:${id}`;
  const windowMs = WINDOWS[kind].ms;
  const log = (hits.get(k) ?? []).filter((t) => t > now - windowMs);
  hits.delete(k);
  if (log.length >= LIMITS[kind]) {
    hits.set(k, log);
    return { ok: false, retryAfterSec: retrySeconds(log[0] + windowMs - now) };
  }
  log.push(now);
  hits.set(k, log);
  if (hits.size > MAX_TRACKED_IDS) hits.delete(hits.keys().next().value as string);
  return { ok: true };
}

const UPSTASH_TIMEOUT_MS = 500;

function defaultUpstash(): UpstashLike | null {
  if (upstashSingleton !== undefined) return upstashSingleton;
  const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = env();
  if (!url || !token) return (upstashSingleton = null);
  try {
    const redis = new Redis({ url, token });
    const make = (kind: RateKind) =>
      new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(LIMITS[kind], WINDOWS[kind].label),
        prefix: `rl:${kind}`,
        // A slow Upstash call resolves as allowed after this long (fail open).
        timeout: UPSTASH_TIMEOUT_MS,
      });
    const limiters = {
      ip: make("ip"),
      key: make("key"),
      email: make("email"),
      "magic-ip": make("magic-ip"),
      "demo-ip": make("demo-ip"),
    };
    return (upstashSingleton = { limit: (kind, id) => limiters[kind].limit(id) });
  } catch (err) {
    // Cached: later calls go straight to the in-memory limiter.
    console.warn("rate-limit: could not create the Upstash client, using in-memory limits", err);
    return (upstashSingleton = null);
  }
}

export async function checkRateLimit(
  kind: RateKind,
  id: string,
  deps: RateLimitDeps = {},
): Promise<RateResult> {
  const now = (deps.now ?? Date.now)();
  const upstash = deps.upstash === undefined ? defaultUpstash() : deps.upstash;
  if (!upstash) return memoryCheck(kind, id, now);
  try {
    const r = await upstash.limit(kind, id);
    return r.success ? { ok: true } : { ok: false, retryAfterSec: retrySeconds(r.reset - now) };
  } catch (err) {
    if (now - lastWarn >= WARN_EVERY_MS) {
      lastWarn = now;
      console.warn("rate-limit: Upstash unavailable, failing open", err);
    }
    return { ok: true };
  }
}
