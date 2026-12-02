import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getClickHouse } from "./clickhouse";
import { migrateClickHouse } from "./clickhouse-migrate";

const migrationCount = readdirSync("clickhouse/migrations").filter((f) =>
  f.endsWith(".sql"),
).length;

describe("clickhouse migrations", () => {
  it("are idempotent", async () => {
    await migrateClickHouse();
    await migrateClickHouse();
    const rs = await getClickHouse().query({
      query: "SELECT count() AS n FROM _migrations",
      format: "JSONEachRow",
    });
    const [row] = await rs.json<{ n: string }>();
    expect(Number(row.n)).toBe(migrationCount);
  });

  it("creates events and ingest_rejections tables", async () => {
    const rs = await getClickHouse().query({
      query:
        "SELECT name FROM system.tables WHERE database = currentDatabase() AND name IN ('events','ingest_rejections') ORDER BY name",
      format: "JSONEachRow",
    });
    expect((await rs.json<{ name: string }>()).map((r) => r.name)).toEqual([
      "events",
      "ingest_rejections",
    ]);
  });

  it("round-trips an event row through async insert", async () => {
    const ch = getClickHouse();
    const projectId = `prj_test_${crypto.randomUUID()}`;
    const eventId = crypto.randomUUID();
    await ch.insert({
      table: "events",
      format: "JSONEachRow",
      values: [
        {
          project_id: projectId,
          schema_version: 1,
          received_at: "2026-01-01 00:00:01.000",
          event_id: eventId,
          timestamp: "2026-01-01 00:00:00.000",
          type: "tool_call",
          transport_session_id: null,
          user_id: null,
          anonymous_id: "anon",
          client: "claude",
          client_name: "c",
          client_version: "1",
          sdk_version: "0",
          is_synthetic: false,
          tool_name: "search",
          args: "{}",
          intent_hint: null,
          duration_ms: 12,
          is_error: false,
          error_message: null,
          result_size: 3,
        },
      ],
    });
    const rs = await ch.query({
      query:
        "SELECT tool_name, duration_ms, properties FROM events WHERE project_id = {p:String}",
      query_params: { p: projectId },
      format: "JSONEachRow",
    });
    expect(await rs.json()).toEqual([
      { tool_name: "search", duration_ms: 12, properties: "{}" },
    ]);
  });

  it("applies a migration file containing two statements", async () => {
    const ch = getClickHouse();
    const id = crypto.randomUUID().replaceAll("-", "");
    const name = `999_test_${id}.sql`;
    const dir = mkdtempSync(join(tmpdir(), "migrations-"));
    writeFileSync(
      join(dir, name),
      `-- two statements; one has a semicolon in a comment\nCREATE TABLE t1_${id} (x UInt8) ENGINE = MergeTree ORDER BY x;\n\nCREATE TABLE t2_${id} (y UInt8) ENGINE = MergeTree ORDER BY y;\n`,
    );
    try {
      await migrateClickHouse(dir);
      const rs = await ch.query({
        query:
          "SELECT name FROM system.tables WHERE database = currentDatabase() AND name IN ({a:String},{b:String}) ORDER BY name",
        query_params: { a: `t1_${id}`, b: `t2_${id}` },
        format: "JSONEachRow",
      });
      expect((await rs.json()).length).toBe(2);
    } finally {
      await ch.command({ query: `DROP TABLE IF EXISTS t1_${id}` });
      await ch.command({ query: `DROP TABLE IF EXISTS t2_${id}` });
      await ch.command({
        query: "ALTER TABLE _migrations DELETE WHERE name = {n:String}",
        query_params: { n: name },
        clickhouse_settings: { mutations_sync: "2" },
      });
      rmSync(dir, { recursive: true });
    }
  });
});
