import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "./db/client";
import { apiKeys, projects } from "./db/schema";
import { createHash } from "node:crypto";
import {
  KEY_CACHE_MAX,
  clearKeyCache,
  createProjectKey,
  keyCacheSize,
  listKeys,
  resolveProjectKey,
  revokeKey,
} from "./keys";

async function newProject() {
  const [p] = await getDb()
    .insert(projects)
    .values({ name: "keys-test" })
    .returning();
  return p.id;
}

describe("project keys", () => {
  beforeEach(() => clearKeyCache());

  it("round-trips a created key to its project", async () => {
    const projectId = await newProject();
    expect(projectId).toMatch(/^prj_/);
    const key = await createProjectKey(projectId);
    expect(key).toMatch(/^trib_pk_[A-Za-z0-9]{32}$/);
    expect(await resolveProjectKey(key)).toEqual({ projectId: projectId, kind: "secret" });
  });

  it("createProjectKey('publishable') returns a trib_pub_ key that resolves as publishable", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId, "publishable");
    expect(key).toMatch(/^trib_pub_[A-Za-z0-9]{32}$/);
    expect(await resolveProjectKey(key)).toEqual({ projectId, kind: "publishable" });
    clearKeyCache();
    expect(await resolveProjectKey(key)).toEqual({ projectId, kind: "publishable" });
    const keys = await listKeys(projectId);
    expect(keys.map((k) => k.kind)).toEqual(["publishable"]);
    expect(keys[0].prefix).toMatch(/^trib_pub_/);
  });

  it("rejects an invalid kind at the database", async () => {
    const projectId = await newProject();
    await expect(
      getDb().insert(apiKeys).values({ projectId, keyHash: "h" + crypto.randomUUID(), keyPrefix: "x", kind: "bogus" }),
    ).rejects.toThrow();
  });

  it("never stores the plaintext key", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId);
    const rows = await getDb()
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.projectId, projectId));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(key.slice(-32));
    expect(rows[0].keyHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns null for unknown keys", async () => {
    expect(await resolveProjectKey("trib_pk_" + "x".repeat(32))).toBeNull();
  });

  it("returns null for revoked keys once the cache is cleared", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId);
    expect(await resolveProjectKey(key)).toEqual({ projectId: projectId, kind: "secret" });
    await getDb()
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(eq(apiKeys.projectId, projectId));
    clearKeyCache();
    expect(await resolveProjectKey(key)).toBeNull();
  });

  it("does not cache unknown keys", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId);
    // A failed lookup of a string must not poison a later valid key with that string.
    const unknown = `trib_pk_${crypto.randomUUID().replaceAll("-", "")}`;
    const hash = createHash("sha256").update(unknown).digest("hex");
    expect(await resolveProjectKey(unknown)).toBeNull();
    expect(keyCacheSize()).toBe(0);
    await getDb().insert(apiKeys).values({ projectId, keyHash: hash, keyPrefix: "trib_pk_nnnn" });
    expect(await resolveProjectKey(unknown)).toEqual({ projectId: projectId, kind: "secret" });
    expect(await resolveProjectKey(key)).toEqual({ projectId: projectId, kind: "secret" });
  });

  it("never exceeds the cache cap", async () => {
    const projectId = await newProject();
    const n = KEY_CACHE_MAX + 20;
    const tag = crypto.randomUUID();
    const keys = Array.from({ length: n }, (_, i) => `cap_${tag}_${i}`);
    const rows = keys.map((k) => ({
      projectId,
      keyHash: createHash("sha256").update(k).digest("hex"),
      keyPrefix: "cap",
    }));
    for (let i = 0; i < rows.length; i += 2000) {
      await getDb().insert(apiKeys).values(rows.slice(i, i + 2000));
    }
    try {
      for (let i = 0; i < n; i += 200) {
        await Promise.all(keys.slice(i, i + 200).map((k) => resolveProjectKey(k)));
        expect(keyCacheSize()).toBeLessThanOrEqual(KEY_CACHE_MAX);
      }
      expect(keyCacheSize()).toBe(KEY_CACHE_MAX);
    } finally {
      // 10k rows per run would otherwise pile up in the dev database.
      await getDb().delete(apiKeys).where(eq(apiKeys.projectId, projectId));
    }
  }, 60_000);

  it("revoked key stops resolving immediately on this instance", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId);
    expect(await resolveProjectKey(key)).toEqual({ projectId: projectId, kind: "secret" }); // now cached
    const [k] = await listKeys(projectId);
    await revokeKey(projectId, k.id);
    expect(await resolveProjectKey(key)).toBeNull();
  });

  it("listKeys never returns hashes or plaintext", async () => {
    const projectId = await newProject();
    const key = await createProjectKey(projectId);
    const list = await listKeys(projectId);
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(["createdAt", "id", "kind", "prefix", "revokedAt"]);
    expect(list[0].prefix).toBe(key.slice(0, 12));
    expect(list[0].revokedAt).toBeNull();
    expect(JSON.stringify(list)).not.toContain(key.slice(-32));
    expect(JSON.stringify(list)).not.toMatch(/[0-9a-f]{64}/);
  });

  it("revokeKey rejects another project's key and is a no-op when already revoked", async () => {
    const a = await newProject();
    const b = await newProject();
    await createProjectKey(a);
    const [ka] = await listKeys(a);
    await expect(revokeKey(b, ka.id)).rejects.toThrow("key not found");
    expect((await listKeys(a))[0].revokedAt).toBeNull();
    await revokeKey(a, ka.id);
    const first = (await listKeys(a))[0].revokedAt;
    expect(first).not.toBeNull();
    await revokeKey(a, ka.id);
    expect((await listKeys(a))[0].revokedAt).toBe(first);
  });
});
