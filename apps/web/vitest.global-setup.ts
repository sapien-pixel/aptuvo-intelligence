import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { getClickHouse } from "./src/server/clickhouse";
import { migrateClickHouse } from "./src/server/clickhouse-migrate";
import { config } from "./src/server/config";

export default async function setup() {
  await migrateClickHouse();
  await getClickHouse().close();
  const pg = postgres(config().databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(pg), { migrationsFolder: "./drizzle" });
  } finally {
    await pg.end();
  }
}
