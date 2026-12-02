export type CachedClient = { name: string; version: string };

const TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 10_000;

// Map iteration order is insertion order, so re-inserting on access gives LRU eviction.
const entries = new Map<string, { client: CachedClient; expires: number }>();

export function cacheClient(sessionId: string, client: CachedClient): void {
  entries.delete(sessionId);
  entries.set(sessionId, { client, expires: Date.now() + TTL_MS });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value as string;
    entries.delete(oldest);
  }
}

export function lookupClient(sessionId: string): CachedClient | undefined {
  const hit = entries.get(sessionId);
  if (!hit) return undefined;
  entries.delete(sessionId);
  if (hit.expires <= Date.now()) return undefined;
  entries.set(sessionId, hit);
  return hit.client;
}

export function clearClientCache(): void {
  entries.clear();
}
