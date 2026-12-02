import { describe, expect, it } from "vitest";
import { PRODUCTION_VARS, parseEnv } from "./env";

describe("env", () => {
  it("throws listing every missing production variable", () => {
    expect(PRODUCTION_VARS).toHaveLength(13);
    let message = "";
    try {
      parseEnv({ NODE_ENV: "production" });
    } catch (e) {
      message = (e as Error).message;
    }
    for (const name of PRODUCTION_VARS) expect(message).toContain(name);
  });

  it("rejects a short BETTER_AUTH_SECRET in production", () => {
    const full = Object.fromEntries(PRODUCTION_VARS.map((k) => [k, "https://x.example"]));
    expect(() =>
      parseEnv({ ...full, NODE_ENV: "production", BETTER_AUTH_SECRET: "short" }),
    ).toThrow(/BETTER_AUTH_SECRET/);
    expect(() =>
      parseEnv({ ...full, NODE_ENV: "production", BETTER_AUTH_SECRET: "x".repeat(32) }),
    ).not.toThrow();
  });

  it("rejects the development BETTER_AUTH_SECRET in production", () => {
    const full = Object.fromEntries(PRODUCTION_VARS.map((k) => [k, "https://x.example"]));
    const secret = parseEnv({ NODE_ENV: "development" }).BETTER_AUTH_SECRET;
    expect(() => parseEnv({ ...full, NODE_ENV: "production", BETTER_AUTH_SECRET: secret })).toThrow(
      /BETTER_AUTH_SECRET/,
    );
  });

  it("requires an https BETTER_AUTH_URL in production", () => {
    const full = Object.fromEntries(PRODUCTION_VARS.map((k) => [k, "https://x.example"]));
    const prod = { ...full, NODE_ENV: "production", BETTER_AUTH_SECRET: "x".repeat(32) };
    expect(() => parseEnv({ ...prod, BETTER_AUTH_URL: "http://app.example" })).toThrow(
      /BETTER_AUTH_URL/,
    );
    expect(() => parseEnv({ ...prod, BETTER_AUTH_URL: "https://app.example" })).not.toThrow();
    // Development keeps working with the local http default.
    expect(() => parseEnv({ NODE_ENV: "development" })).not.toThrow();
  });

  it("uses local defaults in development", () => {
    const e = parseEnv({ NODE_ENV: "development" });
    expect(e.DATABASE_URL).toBe("postgres://postgres:postgres@localhost:5432/tributary");
    expect(e.CLICKHOUSE_URL).toBe("http://localhost:8123");
    expect(e.CLICKHOUSE_USER).toBe("default");
    expect(e.CLICKHOUSE_PASSWORD).toBe("");
    expect(e.CLICKHOUSE_DB).toBe("tributary");
    expect(e.BETTER_AUTH_SECRET).toBe("dev-only-secret-change-me-0123456789abcdef");
    expect(e.BETTER_AUTH_URL).toBe("http://localhost:3000");
    expect(e.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(e.RESEND_API_KEY).toBeUndefined();
    expect(e.UPSTASH_REDIS_REST_URL).toBeUndefined();
  });

  it("treats blank values as unset", () => {
    const e = parseEnv({ NODE_ENV: "development", GOOGLE_CLIENT_ID: "", CLICKHOUSE_DB: "" });
    expect(e.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(e.CLICKHOUSE_DB).toBe("tributary");
  });
});

describe("env: AI variables", () => {
  it("accepts them optionally and does not require them in production", () => {
    expect(PRODUCTION_VARS).not.toContain("ANTHROPIC_API_KEY");
    const e = parseEnv({
      NODE_ENV: "development",
      ANTHROPIC_API_KEY: "k",
      INTENTS_ENABLED: "false",
      CRON_SECRET: "s",
      AI_FAKE: "1",
    });
    expect(e).toMatchObject({ ANTHROPIC_API_KEY: "k", INTENTS_ENABLED: "false", CRON_SECRET: "s", AI_FAKE: "1" });
    expect(parseEnv({ NODE_ENV: "development" }).ANTHROPIC_API_KEY).toBeUndefined();
  });
});
