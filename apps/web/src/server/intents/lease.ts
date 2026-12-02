import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { labellingLeases } from "../db/schema";
import { LEASE_MS } from "./constants";

export type Lease = {
  /** Identifies this holder's lease (its expires_at, exactly as Postgres stores it). */
  token: string;
  expiresAtMs: number;
};

/** Takes the project's labelling lease for `ms`, atomically; null while another run holds it. */
export async function acquireLeaseToken(projectId: string, ms: number = LEASE_MS): Promise<Lease | null> {
  const [row] = await getDb()
    .insert(labellingLeases)
    .values({ projectId, expiresAt: sql`clock_timestamp() + ${ms} * interval '1 millisecond'` })
    .onConflictDoUpdate({
      target: labellingLeases.projectId,
      set: { expiresAt: sql`excluded.expires_at` },
      setWhere: sql`${labellingLeases.expiresAt} < clock_timestamp()`,
    })
    .returning({
      token: sql<string>`${labellingLeases.expiresAt}::text`,
      expiresAtMs: sql<string>`floor(extract(epoch from ${labellingLeases.expiresAt}) * 1000)`,
    });
  return row ? { token: row.token, expiresAtMs: Number(row.expiresAtMs) } : null;
}

export async function acquireLease(projectId: string, ms: number = LEASE_MS): Promise<boolean> {
  return (await acquireLeaseToken(projectId, ms)) !== null;
}

/**
 * Releases the lease. With `token`, only if it is still that holder's: a run that overran its
 * lease must not release the one another run has taken since.
 */
export async function releaseLease(projectId: string, token?: string): Promise<void> {
  await getDb()
    .delete(labellingLeases)
    .where(
      and(
        eq(labellingLeases.projectId, projectId),
        token === undefined ? undefined : sql`${labellingLeases.expiresAt} = ${token}::timestamptz`,
      ),
    );
}
