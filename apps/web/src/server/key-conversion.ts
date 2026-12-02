import { eq } from "drizzle-orm";
import { getClickHouse } from "./clickhouse";
import { getDb } from "./db/client";
import { projects } from "./db/schema";

const NAMES_LIMIT = 50;

/** Distinct `track` event names sent in the last 90 days, most frequent first (max 50). */
export async function trackEventNames(projectId: string): Promise<string[]> {
  const rs = await getClickHouse().query({
    query: `SELECT name FROM events
            WHERE project_id = {projectId:String} AND type = 'track' AND name != ''
              AND timestamp >= now() - INTERVAL 90 DAY
            GROUP BY name ORDER BY count() DESC, name ASC
            LIMIT ${NAMES_LIMIT}`,
    query_params: { projectId },
    format: "JSONEachRow",
  });
  return (await rs.json<{ name: string }>()).map((r) => r.name);
}

/** The stored key conversion, else the project's only track name (auto), else null. */
export async function getKeyConversion(projectId: string): Promise<{ name: string | null; auto: boolean }> {
  const [row] = await getDb()
    .select({ name: projects.keyConversionEvent })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (row?.name) return { name: row.name, auto: false };
  const names = await trackEventNames(projectId);
  return names.length === 1 ? { name: names[0], auto: true } : { name: null, auto: false };
}

/** Callers validate `name` against trackEventNames and check write access. */
export async function setKeyConversion(projectId: string, name: string | null): Promise<void> {
  await getDb().update(projects).set({ keyConversionEvent: name }).where(eq(projects.id, projectId));
}
