import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";
import type { AppSession } from "../../../../server/auth";
import { getDb } from "../../../../server/db/client";
import { apiKeys, member, organization, projects, user } from "../../../../server/db/schema";
import { clearKeyCache, createProjectKey, listKeys, resolveProjectKey } from "../../../../server/keys";
import { createKey, revokeKeyById } from "./keys-actions-core";

const db = () => getDb();

async function makeUser() {
  const id = `u_${nanoid(8)}`;
  await db().insert(user).values({ id, name: "T", email: `${id}@example.com` });
  return id;
}
async function makeOrg(userId: string) {
  const id = `o_${nanoid(8)}`;
  await db().insert(organization).values({ id, name: "Org", slug: id, createdAt: new Date() });
  await db().insert(member).values({
    id: `m_${nanoid(8)}`, organizationId: id, userId, role: "owner", createdAt: new Date(),
  });
  return id;
}
const as = (userId: string) => ({
  getSession: async (): Promise<AppSession | null> => ({
    user: { id: userId, email: `${userId}@example.com`, name: "T" },
    activeOrganizationId: "",
  }),
});
const samples: string[] = [];
afterAll(async () => {
  for (const id of samples) {
    await db().delete(apiKeys).where(eq(apiKeys.projectId, id));
    await db().delete(projects).where(eq(projects.id, id));
  }
});
async function makeProject(organizationId: string | null, isSample = false) {
  const [p] = await db().insert(projects).values({ name: "P", organizationId, isSample }).returning();
  if (isSample) samples.push(p.id);
  return p.id;
}
const notFound = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

describe("key actions", () => {
  it("createKeyAction creates a working key for a member", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    const { key } = await createKey(pid, "secret", as(u));
    expect(await resolveProjectKey(key)).toEqual({ projectId: pid, kind: "secret" });
    expect(await listKeys(pid)).toHaveLength(1);
  });

  it("createKey creates a publishable key when asked", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    const { key } = await createKey(pid, "publishable", as(u));
    expect(key).toMatch(/^trib_pub_/);
    expect(await resolveProjectKey(key)).toEqual({ projectId: pid, kind: "publishable" });
    const [k] = await listKeys(pid);
    expect(k.kind).toBe("publishable");
    await revokeKeyById(pid, k.id, as(u));
    clearKeyCache();
    expect(await resolveProjectKey(key)).toBeNull();
  });

  it("createKeyAction refuses without write access", async () => {
    const owner = await makeUser();
    const outsider = await makeUser();
    const sample = await makeProject(null, true);
    await expect(createKey(sample, "secret", as(outsider))).rejects.toThrow("read-only project");
    const pid = await makeProject(await makeOrg(owner));
    await expect(createKey(pid, "secret", as(outsider))).rejects.toMatchObject(notFound);
    expect(await listKeys(sample)).toHaveLength(0);
    expect(await listKeys(pid)).toHaveLength(0);
  });

  it("key actions refuse a missing session before anything else", async () => {
    const pid = await makeProject(await makeOrg(await makeUser()));
    await createProjectKey(pid);
    const [k] = await listKeys(pid);
    const signedOut = { getSession: async (): Promise<AppSession | null> => null };
    await expect(createKey(pid, "secret", signedOut)).rejects.toThrow("read-only project");
    await expect(revokeKeyById(pid, k.id, signedOut)).rejects.toThrow("read-only project");
    expect(await listKeys(pid)).toHaveLength(1);
    expect((await listKeys(pid))[0].revokedAt).toBeNull();
  });

  it("revokeKeyAction revokes a key and refuses the sample project", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    await createProjectKey(pid);
    const [k] = await listKeys(pid);
    await revokeKeyById(pid, k.id, as(u));
    expect((await listKeys(pid))[0].revokedAt).not.toBeNull();

    const sample = await makeProject(null, true);
    await createProjectKey(sample);
    const [sk] = await listKeys(sample);
    await expect(revokeKeyById(sample, sk.id, as(u))).rejects.toThrow("read-only project");
    expect((await listKeys(sample))[0].revokedAt).toBeNull();
  });

  it("revokeKeyAction cannot revoke a key belonging to another project", async () => {
    const u = await makeUser();
    const mine = await makeProject(await makeOrg(u));
    const theirs = await makeProject(await makeOrg(await makeUser()));
    await createProjectKey(theirs);
    const [k] = await listKeys(theirs);
    await expect(revokeKeyById(mine, k.id, as(u))).rejects.toThrow("key not found");
    expect((await listKeys(theirs))[0].revokedAt).toBeNull();
  });
});
