import { BRAND } from "@tributary/schema";
import { and, asc, eq, isNull } from "drizzle-orm";
import { createHash, randomInt } from "node:crypto";
import { getDb } from "./db/client";
import { apiKeys } from "./db/schema";

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const KEY_BODY_LENGTH = 32;
const CACHE_TTL_MS = 60_000;

export const KEY_CACHE_MAX = 10_000;

// Positive results only: unknown keys are never cached, so junk keys can't grow it.
// Map iterates in insertion order, so the first key is the oldest.
export type KeyKind = "secret" | "publishable";

const cache = new Map<string, { projectId: string; kind: KeyKind; expires: number }>();

export function keyCacheSize(): number {
  return cache.size;
}

const hashKey = (key: string) =>
  createHash("sha256").update(key).digest("hex");

// Test hook: drop cached lookups (e.g. after revoking a key).
export function clearKeyCache(): void {
  cache.clear();
}

export async function createProjectKey(
  projectId: string,
  kind: KeyKind = "secret",
): Promise<string> {
  const prefix = kind === "publishable" ? BRAND.publishableKeyPrefix : BRAND.keyPrefix;
  let body = "";
  for (let i = 0; i < KEY_BODY_LENGTH; i++) {
    body += ALPHABET[randomInt(ALPHABET.length)];
  }
  const key = `${prefix}${body}`;
  await getDb().insert(apiKeys).values({
    projectId,
    keyHash: hashKey(key),
    keyPrefix: key.slice(0, prefix.length + 4),
    kind,
  });
  return key;
}

export async function resolveProjectKey(
  key: string,
): Promise<{ projectId: string; kind: KeyKind } | null> {
  const hash = hashKey(key);
  const hit = cache.get(hash);
  if (hit) {
    if (hit.expires > Date.now()) return { projectId: hit.projectId, kind: hit.kind };
    cache.delete(hash);
  }

  const [row] = await getDb()
    .select({ projectId: apiKeys.projectId, kind: apiKeys.kind })
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (cache.size >= KEY_CACHE_MAX) {
    cache.delete(cache.keys().next().value!);
  }
  const kind: KeyKind = row.kind === "publishable" ? "publishable" : "secret";
  cache.set(hash, { projectId: row.projectId, kind, expires: Date.now() + CACHE_TTL_MS });
  return { projectId: row.projectId, kind };
}

export type KeySummary = {
  id: string;
  prefix: string;
  kind: KeyKind;
  createdAt: string;
  revokedAt: string | null;
};

/** Safe to show: ids and prefixes only, never hashes or plaintext. */
export async function listKeys(projectId: string): Promise<KeySummary[]> {
  const rows = await getDb()
    .select({
      id: apiKeys.id,
      prefix: apiKeys.keyPrefix,
      kind: apiKeys.kind,
      createdAt: apiKeys.createdAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, projectId))
    .orderBy(asc(apiKeys.createdAt), asc(apiKeys.id));
  return rows.map((r) => ({
    id: r.id,
    prefix: r.prefix,
    kind: r.kind === "publishable" ? "publishable" : "secret",
    createdAt: r.createdAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
  }));
}

/**
 * Revokes a key of this project and drops it from this instance's cache.
 * Other instances keep honouring it until their cache entry expires (60 s).
 */
export async function revokeKey(projectId: string, keyId: string): Promise<void> {
  const [row] = await getDb()
    .select({ keyHash: apiKeys.keyHash })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId)))
    .limit(1);
  if (!row) throw new Error("key not found");
  await getDb()
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)));
  cache.delete(row.keyHash);
}
