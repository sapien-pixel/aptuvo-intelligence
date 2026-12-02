import { parseEnv } from "../env";

export const SEED_VARS = [
  "DATABASE_URL",
  "CLICKHOUSE_URL",
  "CLICKHOUSE_USER",
  "CLICKHOUSE_PASSWORD",
  "CLICKHOUSE_DB",
] as const;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export type SeedTargetResult =
  | { ok: true; postgresHost: string; clickhouseHost: string }
  | { ok: false; postgresHost: string; clickhouseHost: string; message: string };

/**
 * Decides whether a sample-project script may write to the databases the environment points
 * at. Local targets are always allowed; a non-local target needs every seed
 * variable set explicitly (no local defaults mixed in) and the --yes flag.
 * With `postgresOnly`, only DATABASE_URL is considered (for scripts that never
 * touch ClickHouse).
 */
export function seedTargetCheck(
  source: Record<string, string | undefined>,
  argv: readonly string[],
  opts: { postgresOnly?: boolean } = {},
): SeedTargetResult {
  const e = parseEnv(source, { strict: false });
  const postgresHost = new URL(e.DATABASE_URL).hostname;
  const clickhouseHost = new URL(e.CLICKHOUSE_URL).hostname;
  const hosts = { postgresHost, clickhouseHost };
  const required: readonly string[] = opts.postgresOnly ? ["DATABASE_URL"] : SEED_VARS;
  const local = opts.postgresOnly
    ? LOCAL_HOSTS.has(postgresHost)
    : LOCAL_HOSTS.has(postgresHost) && LOCAL_HOSTS.has(clickhouseHost);
  if (local) return { ok: true, ...hosts };

  const missing = required.filter((k) => !source[k]);
  if (missing.length > 0) {
    return {
      ok: false,
      ...hosts,
      message: `Refusing to seed a non-local database: set ${missing.join(", ")} explicitly (all of ${required.join(", ")} are required).`,
    };
  }
  if (!argv.includes("--yes")) {
    return {
      ok: false,
      ...hosts,
      message: "Refusing to seed a non-local database without --yes. Check the hosts above, then re-run with --yes.",
    };
  }
  return { ok: true, ...hosts };
}

/** Query parameters postgres.js (libpq style) reads as the server address, overriding the URL's host. */
const PG_HOST_PARAMS = new Set(["host", "hostaddr"]);

/**
 * Whether the local UI fixture seed may run: only when both Postgres and ClickHouse are local.
 * There is no override; --yes is ignored, so seedTargetCheck can only pass on local hosts. A URL
 * whose query could send the connection elsewhere is refused too: a `host`/`hostaddr` parameter
 * on DATABASE_URL, or any query parameter on CLICKHOUSE_URL.
 */
export function uiFixtureTargetOk(source: Record<string, string | undefined>, argv: readonly string[]): boolean {
  if (!seedTargetCheck(source, argv.filter((a) => a !== "--yes")).ok) return false;
  const e = parseEnv(source, { strict: false });
  const pg = new URL(e.DATABASE_URL);
  if ([...pg.searchParams.keys()].some((k) => PG_HOST_PARAMS.has(k.toLowerCase()))) return false;
  return new URL(e.CLICKHOUSE_URL).search === "";
}
