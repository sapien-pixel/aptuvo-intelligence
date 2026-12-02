import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppSession } from "./auth";
import { getDb } from "./db/client";
import { member, organization, projects, user } from "./db/schema";
import { createProject, hasWriteAccess, listProjectsForUser, requireProjectAccess } from "./projects";
import { SAMPLE_PROJECT_ID } from "./sample/public";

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
    id: `m_${nanoid(8)}`,
    organizationId: id,
    userId,
    role: "owner",
    createdAt: new Date(),
  });
  return id;
}

const as = (userId: string, activeOrganizationId = ""): { getSession: () => Promise<AppSession | null> } => ({
  getSession: async () => ({
    user: { id: userId, email: `${userId}@example.com`, name: "T" },
    activeOrganizationId,
  }),
});

const samples: string[] = [];

// Sample projects are visible to everyone, so remove them to keep dev DBs clean.
afterAll(async () => {
  for (const id of samples) await db().delete(projects).where(eq(projects.id, id));
});

async function makeProject(organizationId: string | null, isSample = false, name = "P") {
  const [p] = await db().insert(projects).values({ name, organizationId, isSample }).returning();
  if (isSample) samples.push(p.id);
  return p.id;
}

const signedOut = { getSession: async (): Promise<AppSession | null> => null };

async function expectNotFound(p: Promise<unknown>) {
  await expect(p).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
}

describe("requireProjectAccess", () => {
  it("lets an org member access their project with canWrite", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u), false, "Mine");
    expect(await requireProjectAccess(pid, as(u))).toEqual({
      project: { id: pid, name: "Mine", isSample: false },
      canWrite: true,
      signedIn: true,
    });
  });

  it("404s for a signed-in user outside the project's organization", async () => {
    const owner = await makeUser();
    const outsider = await makeUser();
    await makeOrg(outsider);
    const pid = await makeProject(await makeOrg(owner));
    await expectNotFound(requireProjectAccess(pid, as(outsider)));
  });

  it("404s when signed out (non-sample projects), for unknown projects, and for ownerless projects", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    await expectNotFound(requireProjectAccess(pid, signedOut));
    await expectNotFound(requireProjectAccess("prj_missing", signedOut));
    await expectNotFound(requireProjectAccess("prj_missing", as(u)));
    await expectNotFound(requireProjectAccess(await makeProject(null), as(u)));
  });

  it("gives every signed-in user read-only access to the sample project", async () => {
    const u = await makeUser();
    const sample = await makeProject(null, true, "Sample");
    expect(await requireProjectAccess(sample, as(u))).toEqual({
      project: { id: sample, name: "Sample", isSample: true },
      canWrite: false,
      signedIn: true,
    });
  });

  it("404s signed out for an is_sample project other than prj_sample", async () => {
    const sample = await makeProject(null, true, "Leftover sample");
    await expectNotFound(requireProjectAccess(sample, signedOut));
  });
});

// These touch the real prj_sample row (the dev database's public demo), so they restore it after.
describe("requireProjectAccess on prj_sample", () => {
  type Row = typeof projects.$inferSelect;
  let original: Row | undefined;

  const setSample = async (isSample: boolean) => {
    await db()
      .insert(projects)
      .values({ id: SAMPLE_PROJECT_ID, name: "Sample: Trip Planner", organizationId: null, isSample })
      .onConflictDoUpdate({ target: projects.id, set: { organizationId: null, isSample } });
  };

  beforeAll(async () => {
    [original] = await db().select().from(projects).where(eq(projects.id, SAMPLE_PROJECT_ID));
  });

  afterAll(async () => {
    if (original) {
      const { name, organizationId, isSample } = original;
      await db().update(projects).set({ name, organizationId, isSample }).where(eq(projects.id, SAMPLE_PROJECT_ID));
    } else {
      await db().delete(projects).where(eq(projects.id, SAMPLE_PROJECT_ID));
    }
  });

  it("is readable signed out when the row is a sample, and never writable", async () => {
    await setSample(true);
    expect(await requireProjectAccess(SAMPLE_PROJECT_ID, signedOut)).toMatchObject({
      project: { id: SAMPLE_PROJECT_ID, isSample: true },
      canWrite: false,
      signedIn: false,
    });
    expect(await requireProjectAccess(SAMPLE_PROJECT_ID, as(await makeUser()))).toMatchObject({
      canWrite: false,
      signedIn: true,
    });
  });

  it("404s signed out when the prj_sample row is not flagged is_sample", async () => {
    await setSample(false);
    try {
      await expectNotFound(requireProjectAccess(SAMPLE_PROJECT_ID, signedOut));
    } finally {
      await setSample(true);
    }
  });
});

describe("hasWriteAccess", () => {
  it("is true only for a signed-in member of a non-sample project", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    expect(await hasWriteAccess(pid, as(u))).toBe(true);
    expect(await hasWriteAccess(await makeProject(null, true), as(u))).toBe(false);
  });

  it("rejects a missing session before looking at the project", async () => {
    const u = await makeUser();
    const pid = await makeProject(await makeOrg(u));
    expect(await hasWriteAccess(pid, signedOut)).toBe(false);
    expect(await hasWriteAccess("prj_missing", signedOut)).toBe(false);
    expect(await hasWriteAccess(SAMPLE_PROJECT_ID, signedOut)).toBe(false);
  });

  it("still 404s a signed-in non-member", async () => {
    const pid = await makeProject(await makeOrg(await makeUser()));
    await expectNotFound(hasWriteAccess(pid, as(await makeUser())));
  });
});

describe("listProjectsForUser", () => {
  it("lists only the user's org projects plus the sample project last", async () => {
    const u = await makeUser();
    const other = await makeUser();
    const org = await makeOrg(u);
    const a = await makeProject(org, false, "A");
    const b = await makeProject(org, false, "B");
    await makeProject(await makeOrg(other), false, "Theirs");
    const sample = await makeProject(null, true, "Sample");
    const ids = (await listProjectsForUser(u)).map((p) => p.id);
    expect(ids.slice(0, 2)).toEqual([a, b]);
    expect(ids).toContain(sample);
    const list = await listProjectsForUser(u);
    expect(list.at(-1)?.isSample).toBe(true);
    expect(list.filter((p) => !p.isSample)).toHaveLength(2);
  });
});

describe("createProject", () => {
  it("trims the name, stores it in the active org, and returns a key", async () => {
    const u = await makeUser();
    const org = await makeOrg(u);
    const { projectId, key } = await createProject("  Shop  ", as(u, org));
    const [row] = await db().select().from(projects).where(eq(projects.id, projectId));
    expect(row).toMatchObject({ name: "Shop", organizationId: org, isSample: false });
    expect(key).toMatch(/^[A-Za-z0-9_]+$/);
    expect((await requireProjectAccess(projectId, as(u, org))).canWrite).toBe(true);
  });

  it("rejects empty names and names longer than 80 chars", async () => {
    const u = await makeUser();
    const org = await makeOrg(u);
    await expect(createProject("   ", as(u, org))).rejects.toThrow(/1-80/);
    await expect(createProject("x".repeat(81), as(u, org))).rejects.toThrow(/1-80/);
    await expect(createProject(` ${"x".repeat(80)} `, as(u, org))).resolves.toBeDefined();
  });

  it("fails clearly without an organization or membership", async () => {
    const u = await makeUser();
    const foreign = await makeOrg(await makeUser());
    await expect(createProject("X", as(u, ""))).rejects.toThrow(/organization/);
    await expect(createProject("X", as(u, foreign))).rejects.toThrow(/not a member/);
    await expect(createProject("X", { getSession: async () => null })).rejects.toThrow(/Sign in/);
  });
});
