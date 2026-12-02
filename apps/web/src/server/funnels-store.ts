import { and, asc, eq, sql } from "drizzle-orm";
import type { FunnelDef } from "./analytics/funnels";
import { getDb } from "./db/client";
import { funnels } from "./db/schema";

export type Funnel = FunnelDef & { id: string; projectId: string; isDefault: boolean; createdAt: Date; updatedAt: Date };

const columns = {
  id: funnels.id,
  projectId: funnels.projectId,
  name: funnels.name,
  steps: funnels.steps,
  windowKind: funnels.windowKind,
  windowDays: funnels.windowDays,
  isDefault: funnels.isDefault,
  createdAt: funnels.createdAt,
  updatedAt: funnels.updatedAt,
};

const values = (def: FunnelDef) => ({
  name: def.name,
  steps: def.steps,
  windowKind: def.windowKind,
  windowDays: def.windowDays,
});

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** Serializes default-funnel changes for one project. */
const lockProject = (tx: Tx, projectId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`funnels:${projectId}`}))`);

const scoped = (projectId: string, id: string) => and(eq(funnels.projectId, projectId), eq(funnels.id, id));

/** The project's funnels, oldest first. */
export async function listFunnels(projectId: string): Promise<Funnel[]> {
  return getDb()
    .select(columns)
    .from(funnels)
    .where(eq(funnels.projectId, projectId))
    .orderBy(asc(funnels.createdAt), asc(funnels.id));
}

export async function getFunnel(projectId: string, id: string): Promise<Funnel | null> {
  const [f] = await getDb().select(columns).from(funnels).where(scoped(projectId, id)).limit(1);
  return f ?? null;
}

export async function getDefaultFunnel(projectId: string): Promise<Funnel | null> {
  const [f] = await getDb()
    .select(columns)
    .from(funnels)
    .where(and(eq(funnels.projectId, projectId), eq(funnels.isDefault, true)))
    .limit(1);
  return f ?? null;
}

/** Callers validate `def` with FunnelDefSchema first. The project's first funnel becomes its default. */
export async function createFunnel(projectId: string, def: FunnelDef): Promise<Funnel> {
  return getDb().transaction(async (tx) => {
    await lockProject(tx, projectId);
    const [existing] = await tx
      .select({ id: funnels.id })
      .from(funnels)
      .where(eq(funnels.projectId, projectId))
      .limit(1);
    const [f] = await tx
      .insert(funnels)
      .values({ projectId, ...values(def), isDefault: !existing })
      .returning(columns);
    return f;
  });
}

/** False when the funnel doesn't exist in this project. Clears the old default first (one default per project). */
export async function setDefaultFunnel(projectId: string, id: string): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await lockProject(tx, projectId);
    const [target] = await tx.select({ id: funnels.id }).from(funnels).where(scoped(projectId, id)).limit(1);
    if (!target) return false;
    await tx
      .update(funnels)
      .set({ isDefault: false })
      .where(and(eq(funnels.projectId, projectId), eq(funnels.isDefault, true)));
    await tx.update(funnels).set({ isDefault: true }).where(scoped(projectId, id));
    return true;
  });
}

/** Null when the funnel doesn't exist in this project. */
export async function updateFunnel(projectId: string, id: string, def: FunnelDef): Promise<Funnel | null> {
  const [f] = await getDb()
    .update(funnels)
    .set({ ...values(def), updatedAt: sql`now()` })
    .where(scoped(projectId, id))
    .returning(columns);
  return f ?? null;
}

/** False when the funnel doesn't exist in this project. Deleting the default promotes the oldest remaining funnel. */
export async function deleteFunnel(projectId: string, id: string): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await lockProject(tx, projectId);
    const [gone] = await tx.delete(funnels).where(scoped(projectId, id)).returning({ isDefault: funnels.isDefault });
    if (!gone) return false;
    if (gone.isDefault) {
      const [oldest] = await tx
        .select({ id: funnels.id })
        .from(funnels)
        .where(eq(funnels.projectId, projectId))
        .orderBy(asc(funnels.createdAt), asc(funnels.id))
        .limit(1);
      if (oldest) await tx.update(funnels).set({ isDefault: true }).where(scoped(projectId, oldest.id));
    }
    return true;
  });
}

export const DEFAULT_FUNNEL: FunnelDef = {
  name: "Search → Details → Save → Sign up",
  steps: [
    { kind: "tool", tool: "search_trips" },
    { kind: "tool", tool: "get_trip_details" },
    { kind: "tool", tool: "save_itinerary" },
    { kind: "track", name: "signed_up" },
  ],
  windowKind: "session",
  windowDays: 7,
};

/**
 * Creates DEFAULT_FUNNEL when the project has no funnels. Idempotent and safe to call
 * concurrently: a per-project advisory lock serializes the check and the insert.
 */
export async function seedDefaultFunnel(projectId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockProject(tx, projectId);
    const [existing] = await tx
      .select({ id: funnels.id })
      .from(funnels)
      .where(eq(funnels.projectId, projectId))
      .limit(1);
    if (!existing) await tx.insert(funnels).values({ projectId, ...values(DEFAULT_FUNNEL), isDefault: true });
  });
}
