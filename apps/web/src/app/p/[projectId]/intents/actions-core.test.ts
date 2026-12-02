import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";
import type { AppSession } from "../../../../server/auth";
import { getDb } from "../../../../server/db/client";
import { member, organization, projects, user } from "../../../../server/db/schema";
import { createIntents, listIntents } from "../../../../server/intents/store";
import { mergeIntentCore, renameIntentCore } from "./actions-core";

const db = () => getDb();
const as = (uid: string) => ({
  getSession: async (): Promise<AppSession | null> => ({
    user: { id: uid, email: `${uid}@example.com`, name: "T" },
    activeOrganizationId: "",
  }),
});

async function makeProject() {
  const uid = `u_${nanoid(8)}`;
  const oid = `o_${nanoid(8)}`;
  await db().insert(user).values({ id: uid, name: "T", email: `${uid}@example.com` });
  await db().insert(organization).values({ id: oid, name: "Org", slug: oid, createdAt: new Date() });
  await db().insert(member).values({ id: `m_${nanoid(8)}`, organizationId: oid, userId: uid, role: "owner", createdAt: new Date() });
  const [p] = await db().insert(projects).values({ name: "intent-actions", organizationId: oid }).returning();
  const mk = async (...labels: string[]) =>
    createIntents(p.id, labels.map((label) => ({ label, description: "" })), "user");
  return { projectId: p.id, deps: as(uid), mk };
}

describe("intent actions", () => {
  it("mergeIntent re-points intents previously merged into the source", async () => {
    const { projectId, deps, mk } = await makeProject();
    const [a, b, c] = await mk("Alpha", "Beta", "Gamma");
    expect(await mergeIntentCore(deps, projectId, a.id, b.id)).toEqual({ ok: true });
    expect(await mergeIntentCore(deps, projectId, b.id, c.id)).toEqual({ ok: true });
    const all = await listIntents(projectId, { includeMerged: true });
    expect(all.find((i) => i.id === a.id)?.mergedInto).toBe(c.id);
    expect(all.find((i) => i.id === b.id)?.mergedInto).toBe(c.id);
    expect(all.find((i) => i.id === c.id)?.mergedInto).toBeNull();
  });

  it("rejects merge into self, into a merged intent, or into another project's intent", async () => {
    const { projectId, deps, mk } = await makeProject();
    const other = await makeProject();
    const [a, b, c] = await mk("Alpha", "Beta", "Gamma");
    const [foreign] = await other.mk("Foreign");
    expect(await mergeIntentCore(deps, projectId, a.id, a.id)).toMatchObject({ ok: false, error: "invalid" });
    await mergeIntentCore(deps, projectId, b.id, c.id);
    expect(await mergeIntentCore(deps, projectId, a.id, b.id)).toMatchObject({ ok: false, error: "invalid" });
    expect(await mergeIntentCore(deps, projectId, a.id, foreign.id)).toMatchObject({ ok: false, error: "not-found" });
    expect(await mergeIntentCore(deps, projectId, foreign.id, a.id)).toMatchObject({ ok: false, error: "not-found" });
    const all = await listIntents(projectId, { includeMerged: true });
    expect(all.find((i) => i.id === a.id)?.mergedInto).toBeNull();
  });

  it("rename and merge are refused on the sample project", async () => {
    const [p] = await db().insert(projects).values({ name: "S", isSample: true }).returning();
    try {
      const [a, b] = await createIntents(p.id, [{ label: "A1", description: "" }, { label: "B1", description: "" }], "claude");
      const deps = as(`u_${nanoid(8)}`);
      expect(await renameIntentCore(deps, p.id, a.id, "New")).toEqual({ ok: false, error: "read-only" });
      expect(await mergeIntentCore(deps, p.id, a.id, b.id)).toEqual({ ok: false, error: "read-only" });
      expect((await listIntents(p.id)).map((i) => i.label)).toEqual(["A1", "B1"]);
    } finally {
      await db().delete(projects).where(eq(projects.id, p.id));
    }
  });

  it("rename and merge are refused without a session, even for the project's own intents", async () => {
    const { projectId, mk } = await makeProject();
    const [a, b] = await mk("Alpha", "Beta");
    const signedOut = { getSession: async (): Promise<AppSession | null> => null };
    expect(await renameIntentCore(signedOut, projectId, a.id, "New")).toEqual({ ok: false, error: "read-only" });
    expect(await mergeIntentCore(signedOut, projectId, a.id, b.id)).toEqual({ ok: false, error: "read-only" });
    expect((await listIntents(projectId)).map((i) => i.label)).toEqual(["Alpha", "Beta"]);
  });

  it("renames, trimming, and rejects an empty or 61-char label", async () => {
    const { projectId, deps, mk } = await makeProject();
    const [a] = await mk("Alpha");
    expect(await renameIntentCore(deps, projectId, a.id, "")).toMatchObject({ ok: false, error: "invalid" });
    expect(await renameIntentCore(deps, projectId, a.id, "x".repeat(61))).toMatchObject({ ok: false, error: "invalid" });
    expect(await renameIntentCore(deps, projectId, a.id, "  New name ", "desc")).toEqual({ ok: true });
    expect((await listIntents(projectId))[0]).toMatchObject({ label: "New name", description: "desc" });
    expect(await renameIntentCore(deps, projectId, "int_missing", "Ok")).toMatchObject({ ok: false, error: "not-found" });
  });
});
