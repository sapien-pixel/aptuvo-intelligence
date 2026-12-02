import { getClickHouse } from "./clickhouse";

/** ISO time the project first received a real (non-synthetic) event, or null. */
export async function firstEventAt(projectId: string): Promise<string | null> {
  const rs = await getClickHouse().query({
    query: `SELECT toUnixTimestamp64Milli(min(received_at)) AS ms, count() AS n
            FROM events FINAL
            WHERE project_id = {projectId:String} AND NOT is_synthetic`,
    query_params: { projectId },
    format: "JSONEachRow",
  });
  const [row] = await rs.json<{ ms: string | number; n: string | number }>();
  if (!row || Number(row.n) === 0) return null;
  return new Date(Number(row.ms)).toISOString();
}
