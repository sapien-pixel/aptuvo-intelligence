// Test-only helpers (excluded from the build).
import { vi } from "vitest";

export type Sent = { type: string; [k: string]: unknown };

/** A fetch stand-in that records every event posted to /v1/events. */
export function fakeFetch() {
  const events: Sent[] = [];
  const urls: string[] = [];
  const fetch = vi.fn(async (url: unknown, init?: { body?: string }) => {
    urls.push(String(url));
    const batch = JSON.parse(String(init?.body));
    events.push(...batch.events);
    return new Response(JSON.stringify({ accepted: batch.events.length }), { status: 200 });
  });
  return { events, urls, fetch: fetch as unknown as typeof globalThis.fetch, spy: fetch };
}
