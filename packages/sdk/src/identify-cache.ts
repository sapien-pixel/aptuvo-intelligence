export type CachedIdentity = { userId: string | null; calls: number };

const TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 10_000;

// Keyed by `identityCacheKey` (hashed session id + hashed token, never the raw values) so a reused
// session id presented with different credentials never inherits another user's identity.
// Insertion order gives LRU eviction.
const entries = new Map<string, { identity: CachedIdentity; expires: number }>();

export function cacheIdentity(key: string, identity: CachedIdentity): void {
  entries.delete(key);
  entries.set(key, { identity, expires: Date.now() + TTL_MS });
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value as string);
  }
}

export function lookupIdentity(key: string): CachedIdentity | undefined {
  const hit = entries.get(key);
  if (!hit) return undefined;
  entries.delete(key);
  if (hit.expires <= Date.now()) return undefined;
  entries.set(key, hit);
  return hit.identity;
}

export function clearIdentityCache(): void {
  entries.clear();
}
