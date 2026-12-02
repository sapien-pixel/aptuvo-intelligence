import { createClient } from "@clickhouse/client";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { getClickHouse } from "./clickhouse";
import { config } from "./config";

// Migrations assume a single runner (the deploy build); there is no lock, so concurrent
// runners could apply the same file twice.
// Kept apart from clickhouse.ts so the Next.js bundler never traces the migrations directory.
const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../clickhouse/migrations", import.meta.url),
);

// A statement ends with `;` at line end; empty chunks (e.g. trailing whitespace) are dropped.
const splitStatements = (sql: string) =>
  sql.split(/;\s*$/m).filter((s) => s.trim() !== "");

export async function migrateClickHouse(dir: string = MIGRATIONS_DIR): Promise<void> {
  const c = config();
  // Connect without a database: it may not exist yet.
  const admin = createClient({
    url: c.clickhouseUrl,
    username: c.clickhouseUser,
    password: c.clickhousePassword,
  });
  try {
    await admin.command({
      query: `CREATE DATABASE IF NOT EXISTS \`${c.clickhouseDb}\``,
    });
  } finally {
    await admin.close();
  }

  const ch = getClickHouse();
  await ch.command({
    query: `CREATE TABLE IF NOT EXISTS _migrations
      (name String, applied_at DateTime64(3, 'UTC') DEFAULT now64(3))
      ENGINE = MergeTree ORDER BY name`,
  });
  const rs = await ch.query({
    query: "SELECT name FROM _migrations",
    format: "JSONEachRow",
  });
  const applied = new Set(
    (await rs.json<{ name: string }>()).map((r) => r.name),
  );

  const files = (await readdir(dir))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(`${dir}/${file}`, "utf8");
    for (const query of splitStatements(sql)) await ch.command({ query });
    await ch.insert({
      table: "_migrations",
      values: [{ name: file }],
      format: "JSONEachRow",
    });
  }
}
