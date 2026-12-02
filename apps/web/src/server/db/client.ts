import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config";
import * as schema from "./schema";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// Connection options derived from the URL: TLS for any non-local host, a small
// pool for serverless, and no prepared statements behind Neon's pgbouncer pooler.
export function postgresOptions(url: string): { ssl?: "require"; max: number; prepare?: boolean } {
  const host = new URL(url).hostname;
  const options: { ssl?: "require"; max: number; prepare?: boolean } = { max: 5 };
  if (!LOCAL_HOSTS.has(host)) options.ssl = "require";
  if (host.includes("-pooler")) options.prepare = false;
  return options;
}

let db: ReturnType<typeof create> | undefined;

function create() {
  const url = config().databaseUrl;
  return drizzle(postgres(url, postgresOptions(url)), { schema });
}

export function getDb() {
  db ??= create();
  return db;
}
