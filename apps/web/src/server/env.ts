import { BRAND } from "@tributary/schema";
import { z } from "zod";

// Every variable a production deploy must set. Development and test fall back to
// the local defaults below (matching .env.example and docker-compose).
export const PRODUCTION_VARS = [
  "DATABASE_URL",
  "CLICKHOUSE_URL",
  "CLICKHOUSE_USER",
  "CLICKHOUSE_PASSWORD",
  "CLICKHOUSE_DB",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
] as const;

const LOCAL_DEFAULTS = {
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/tributary",
  CLICKHOUSE_URL: "http://localhost:8123",
  CLICKHOUSE_USER: "default",
  CLICKHOUSE_PASSWORD: "",
  CLICKHOUSE_DB: "tributary",
  BETTER_AUTH_SECRET: "dev-only-secret-change-me-0123456789abcdef",
  BETTER_AUTH_URL: "http://localhost:3000",
  EMAIL_FROM: `${BRAND.name} <onboarding@resend.dev>`,
} as const;

const str = z.string().min(1);
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: str,
  CLICKHOUSE_URL: str,
  CLICKHOUSE_USER: str,
  CLICKHOUSE_PASSWORD: z.string(),
  CLICKHOUSE_DB: str,
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: z.url(),
  GOOGLE_CLIENT_ID: str.optional(),
  GOOGLE_CLIENT_SECRET: str.optional(),
  RESEND_API_KEY: str.optional(),
  EMAIL_FROM: str,
  UPSTASH_REDIS_REST_URL: str.optional(),
  UPSTASH_REDIS_REST_TOKEN: str.optional(),
  ANTHROPIC_API_KEY: str.optional(),
  INTENTS_ENABLED: str.optional(),
  CRON_SECRET: str.optional(),
  AI_FAKE: str.optional(),
});

export type Env = z.infer<typeof schema>;

type Source = Record<string, string | undefined>;

export function parseEnv(
  source: Source,
  { strict = source.NODE_ENV === "production" }: { strict?: boolean } = {},
): Env {
  // Blank values (as in .env.example) count as unset.
  const raw: Source = {};
  for (const [k, v] of Object.entries(source)) if (v !== undefined && v !== "") raw[k] = v;

  if (strict) {
    const missing = PRODUCTION_VARS.filter((k) => raw[k] === undefined);
    if (missing.length > 0) {
      throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
    }
  }

  const result = schema.safeParse(strict ? raw : { ...LOCAL_DEFAULTS, ...raw });
  const issues = result.success
    ? []
    : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  if (result.success && strict) {
    if (result.data.BETTER_AUTH_SECRET === LOCAL_DEFAULTS.BETTER_AUTH_SECRET) {
      issues.push("BETTER_AUTH_SECRET: must not be the development default");
    }
    if (!result.data.BETTER_AUTH_URL.startsWith("https://")) {
      issues.push('BETTER_AUTH_URL: must start with "https://"');
    }
  }
  if (!result.success || issues.length > 0) {
    throw new Error(`Invalid environment variables: ${issues.join("; ")}`);
  }
  return result.data;
}

let cached: Env | undefined;

export function env(): Env {
  // `next build` runs with NODE_ENV=production and evaluates route modules while
  // collecting page data; production values are only enforced at runtime.
  const building = process.env.NEXT_PHASE === "phase-production-build";
  cached ??= parseEnv(process.env, building ? { strict: false } : {});
  return cached;
}
