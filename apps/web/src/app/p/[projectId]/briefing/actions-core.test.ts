import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { describe, expect, it, vi } from "vitest";
import type { ClaudeLike } from "../../../../server/ai/claude";
import { newProject } from "../../../../server/analytics/test-fixtures";
import type { AppSession } from "../../../../server/auth";
import { getDb } from "../../../../server/db/client";
import { member, organization, projects, user } from "../../../../server/db/schema";
import { getInsights } from "../../../../server/insights/store";
import { refreshBriefingCore, refreshBriefingForViewer } from "./actions-core";

const now = new Date("2026-11-22T12:00:00Z");
const db = () => getDb();

const as = (uid: string) => async (): Promise<AppSession | null> => ({
  user: { id: uid, email: `${uid}@example.com`, name: "T" },
  activeOrganizationId: "",
});
const signedOut = async (): Promise<AppSession | null> => null;

async function makeUser() {
  const id = `u_${nanoid(8)}`;
  await db().insert(user).values({ id, name: "T", email: `${id}@example.com` });
  return id;
}

describe("refreshBriefingCore", () => {
  it("refreshBriefing returns a cooldown message within 600 s", async () => {
    const { projectId } = await newProject("briefing-refresh");
    expect(await refreshBriefingCore({ claude: null, now }, projectId)).toEqual({ ok: true });
    const again = await refreshBriefingCore({ claude: null, now: new Date(now.getTime() + 60_000) }, projectId);
    expect(again).toEqual({ ok: false, message: "Refreshed recently — try again in 9 minutes." });
    expect(await refreshBriefingCore({ claude: null, now: new Date(now.getTime() + 600_000) }, projectId)).toEqual({
      ok: true,
    });
  });
});

describe("refreshBriefingForViewer", () => {
  it("never calls Claude on a read-only project, signed in or out", async () => {
    const [sample] = await db().insert(projects).values({ name: "S", isSample: true }).returning();
    try {
      const getClaude = vi.fn((): ClaudeLike | null => null);
      const readOnly = { ok: false, message: "This project is read-only." };
      expect(await refreshBriefingForViewer({ getSession: as(await makeUser()), getClaude, now }, sample.id)).toEqual(
        readOnly,
      );
      expect(await refreshBriefingForViewer({ getSession: signedOut, getClaude, now }, sample.id)).toEqual(readOnly);
      expect(await refreshBriefingForViewer({ getSession: signedOut, getClaude, now }, "prj_sample")).toEqual(readOnly);
      expect(getClaude).not.toHaveBeenCalled();
      expect(await getInsights(sample.id, "2026-11-22")).toBeNull();
    } finally {
      await db().delete(projects).where(eq(projects.id, sample.id));
    }
  });

  it("refreshes for a member of the project", async () => {
    const uid = await makeUser();
    const oid = `o_${nanoid(8)}`;
    await db().insert(organization).values({ id: oid, name: "Org", slug: oid, createdAt: new Date() });
    await db().insert(member).values({ id: `m_${nanoid(8)}`, organizationId: oid, userId: uid, role: "owner", createdAt: new Date() });
    const [p] = await db().insert(projects).values({ name: "Mine", organizationId: oid }).returning();
    const getClaude = vi.fn((): ClaudeLike | null => null);
    expect(await refreshBriefingForViewer({ getSession: as(uid), getClaude, now }, p.id)).toEqual({ ok: true });
    expect(getClaude).toHaveBeenCalledTimes(1);
    expect(await getInsights(p.id, "2026-11-22")).not.toBeNull();
  });
});
