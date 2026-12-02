import { env } from "./env";

// Accessor backed by the validated env().
export function config() {
  const e = env();
  return {
    clickhouseUrl: e.CLICKHOUSE_URL,
    clickhouseUser: e.CLICKHOUSE_USER,
    clickhousePassword: e.CLICKHOUSE_PASSWORD,
    clickhouseDb: e.CLICKHOUSE_DB,
    databaseUrl: e.DATABASE_URL,
  };
}
