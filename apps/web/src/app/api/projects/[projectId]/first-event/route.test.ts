import { nanoid } from "nanoid";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ current: null as null | { userId: string } }));
vi.mock("@/server/auth", () => ({
  getSession: async () =>
    session.current && {
      user: { id: session.current.userId, email: "x@example.com", name: "T" },
      activeOrganizationId: "",
    },
}));

import { getDb } from "@/server/db/client";
import { member, organization, projects, user } from "@/server/db/schema";
import { SAMPLE_PROJECT_ID } from "@/server/sample/public";

const firstEventAt = vi.hoisted(() => vi.fn());
vi.mock("@/server/first-event", async (importActual) => {
  const actual = await importActual<typeof import("@/server/first-event")>();
  return { ...actual, firstEventAt: firstEventAt.mockImplementation(actual.firstEventAt) };
});
// The sample's access result is stubbed: projects.test.ts flips the shared prj_sample row.
vi.mock("@/server/projects", async (importActual) => {
  const actual = await importActual<typeof import("@/server/projects")>();
  return {
    ...actual,
    requireProjectAccess: async (id: string) =>
      id === "prj_sample"
        ? { project: { id, name: "Sample", isSample: true }, canWrite: false, signedIn: session.current !== null }
        : actual.requireProjectAccess(id),
  };
});

import { GET } from "./route";

async function setup() {
  const uid = `u_${nanoid(8)}`;
  const oid = `o_${nanoid(8)}`;
  await getDb().insert(user).values({ id: uid, name: "T", email: `${uid}@example.com` });
  await getDb().insert(organization).values({ id: oid, name: "Org", slug: oid, createdAt: new Date() });
  await getDb()
    .insert(member)
    .values({ id: `m_${nanoid(8)}`, organizationId: oid, userId: uid, role: "owner", createdAt: new Date() });
  const [p] = await getDb().insert(projects).values({ name: "P", organizationId: oid }).returning();
  return { uid, projectId: p.id };
}

const call = (projectId: string) =>
  GET(new Request("http://localhost/x"), { params: Promise.resolve({ projectId }) });

describe("GET first-event", () => {
  beforeEach(() => {
    session.current = null;
    firstEventAt.mockClear();
  });

  it("404s when signed out", async () => {
    const { projectId } = await setup();
    expect((await call(projectId)).status).toBe(404);
  });

  // Pages of the sample are readable signed out; this route is not, and the proxy doesn't limit it.
  it("404s signed out for the public sample, without querying events", async () => {
    expect((await call(SAMPLE_PROJECT_ID)).status).toBe(404);
    expect(firstEventAt).not.toHaveBeenCalled();
  });

  it("404s for a project the user can't access", async () => {
    const { projectId } = await setup();
    const other = await setup();
    session.current = { userId: other.uid };
    expect((await call(projectId)).status).toBe(404);
  });

  it("returns receivedAt null with no-store for a member", async () => {
    const { uid, projectId } = await setup();
    session.current = { userId: uid };
    const res = await call(projectId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ receivedAt: null });
  });
});
