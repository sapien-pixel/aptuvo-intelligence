import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";
import { newProject, track } from "../../../../server/analytics/test-fixtures";
import type { AppSession } from "../../../../server/auth";
import { getDb } from "../../../../server/db/client";
import { member, organization, projects, user } from "../../../../server/db/schema";
import { getKeyConversion } from "../../../../server/key-conversion";
import { setKeyConversionCore } from "./key-conversion-actions-core";

const db = () => getDb();
async function makeMember(projectId: string) {
  const uid = `u_${nanoid(8)}`;
  const oid = `o_${nanoid(8)}`;
  await db().insert(user).values({ id: uid, name: "T", email: `${uid}@example.com` });
  await db().insert(organization).values({ id: oid, name: "Org", slug: oid, createdAt: new Date() });
  await db().insert(member).values({ id: `m_${nanoid(8)}`, organizationId: oid, userId: uid, role: "owner", createdAt: new Date() });
  await db().update(projects).set({ organizationId: oid }).where(eq(projects.id, projectId));
  return as(uid);
}
const as = (uid: string) => ({
  getSession: async (): Promise<AppSession | null> => ({
    user: { id: uid, email: `${uid}@example.com`, name: "T" },
    activeOrganizationId: "",
  }),
});

describe("setKeyConversionCore", () => {
  it("setKeyConversion rejects a name the project never sent", async () => {
    const { projectId, ingest } = await newProject("kc-actions");
    await ingest([track({ name: "a", timestamp: new Date().toISOString() }), track({ name: "b", timestamp: new Date().toISOString() })]);
    const deps = await makeMember(projectId);
    expect(await setKeyConversionCore(deps, projectId, "never_sent")).toEqual({ ok: false, error: "invalid" });
    expect((await getKeyConversion(projectId)).name).toBeNull();
    expect(await setKeyConversionCore(deps, projectId, "b")).toEqual({ ok: true });
    expect(await getKeyConversion(projectId)).toEqual({ name: "b", auto: false });
    expect(await setKeyConversionCore(deps, projectId, null)).toEqual({ ok: true });
    expect((await getKeyConversion(projectId)).name).toBeNull();
  });

  it("setKeyConversion is refused without a session", async () => {
    const { projectId } = await newProject("kc-signed-out");
    await makeMember(projectId);
    expect(await setKeyConversionCore({ getSession: async (): Promise<AppSession | null> => null }, projectId, null)).toEqual({
      ok: false,
      error: "read-only",
    });
  });

  it("setKeyConversion is refused on the sample project", async () => {
    const [p] = await db().insert(projects).values({ name: "S", isSample: true }).returning();
    try {
      const deps = as(`u_${nanoid(8)}`);
      expect(await setKeyConversionCore(deps, p.id, null)).toEqual({ ok: false, error: "read-only" });
    } finally {
      await db().delete(projects).where(eq(projects.id, p.id));
    }
  });
});
