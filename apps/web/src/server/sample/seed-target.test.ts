import { describe, expect, it } from "vitest";
import { seedTargetCheck, uiFixtureTargetOk } from "./seed-target";

const REMOTE = {
  DATABASE_URL: "postgres://u:p@ep-cool-1234-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
  CLICKHOUSE_URL: "https://abc123.us-east-1.aws.clickhouse.cloud:8443",
  CLICKHOUSE_USER: "default",
  CLICKHOUSE_PASSWORD: "secret",
  CLICKHOUSE_DB: "tributary",
};

describe("seedTargetCheck", () => {
  it("allows the local defaults without --yes and reports the hosts", () => {
    const r = seedTargetCheck({}, []);
    expect(r.ok).toBe(true);
    expect(r.postgresHost).toBe("localhost");
    expect(r.clickhouseHost).toBe("localhost");
  });

  it("treats 127.0.0.1 and ::1 as local", () => {
    const r = seedTargetCheck(
      { DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x", CLICKHOUSE_URL: "http://[::1]:8123" },
      [],
    );
    expect(r.ok).toBe(true);
  });

  it("refuses a remote target without --yes", () => {
    const r = seedTargetCheck(REMOTE, []);
    expect(r.ok).toBe(false);
    expect(r.postgresHost).toBe("ep-cool-1234-pooler.us-east-2.aws.neon.tech");
    expect(r.clickhouseHost).toBe("abc123.us-east-1.aws.clickhouse.cloud");
    if (!r.ok) expect(r.message).toMatch(/--yes/);
  });

  it("allows a remote target with every variable set and --yes", () => {
    expect(seedTargetCheck(REMOTE, ["--yes"]).ok).toBe(true);
  });

  it("refuses a remote target when any variable falls back to a default, even with --yes", () => {
    for (const name of Object.keys(REMOTE)) {
      const env: Record<string, string | undefined> = { ...REMOTE, [name]: undefined };
      const r = seedTargetCheck(env, ["--yes"]);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toContain(name);
    }
  });

  it("treats a blank variable as unset", () => {
    const r = seedTargetCheck({ ...REMOTE, CLICKHOUSE_PASSWORD: "" }, ["--yes"]);
    expect(r.ok).toBe(false);
  });

  it("guards when only one side is remote", () => {
    const r = seedTargetCheck({ CLICKHOUSE_URL: REMOTE.CLICKHOUSE_URL }, ["--yes"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("DATABASE_URL");
  });

  describe("postgresOnly", () => {
    const opts = { postgresOnly: true };
    it("ignores a remote ClickHouse and allows a local Postgres", () => {
      const r = seedTargetCheck({ CLICKHOUSE_URL: REMOTE.CLICKHOUSE_URL }, [], opts);
      expect(r.ok).toBe(true);
    });
    it("refuses a remote Postgres without --yes", () => {
      const r = seedTargetCheck({ DATABASE_URL: REMOTE.DATABASE_URL }, [], opts);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/--yes/);
    });
    it("allows a remote Postgres with --yes and only DATABASE_URL set", () => {
      expect(seedTargetCheck({ DATABASE_URL: REMOTE.DATABASE_URL }, ["--yes"], opts).ok).toBe(true);
    });
  });
});

describe("uiFixtureTargetOk", () => {
  it("allows the local defaults", () => {
    expect(uiFixtureTargetOk({}, [])).toBe(true);
  });

  it("allows explicit local hosts", () => {
    expect(
      uiFixtureTargetOk({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x", CLICKHOUSE_URL: "http://[::1]:8123" }, []),
    ).toBe(true);
  });

  it("refuses a remote target even with every variable set and --yes", () => {
    expect(uiFixtureTargetOk({ ...REMOTE, DATABASE_URL: "postgres://x@db.neon.tech/x" }, ["--yes"])).toBe(false);
    expect(uiFixtureTargetOk(REMOTE, ["--yes"])).toBe(false);
  });

  it("refuses when only one side is remote", () => {
    expect(uiFixtureTargetOk({ DATABASE_URL: REMOTE.DATABASE_URL }, ["--yes"])).toBe(false);
    expect(uiFixtureTargetOk({ CLICKHOUSE_URL: REMOTE.CLICKHOUSE_URL }, ["--yes"])).toBe(false);
  });

  it("refuses a local DATABASE_URL whose host or hostaddr parameter points elsewhere", () => {
    expect(uiFixtureTargetOk({ DATABASE_URL: "postgres://u@localhost/db?host=remote" }, [])).toBe(false);
    expect(uiFixtureTargetOk({ DATABASE_URL: "postgres://u@localhost/db?sslmode=disable&hostaddr=10.0.0.1" }, [])).toBe(false);
    expect(uiFixtureTargetOk({ DATABASE_URL: "postgres://u@localhost/db?HOST=remote" }, [])).toBe(false);
  });

  it("refuses a local CLICKHOUSE_URL with any query parameters", () => {
    expect(uiFixtureTargetOk({ CLICKHOUSE_URL: "http://localhost:8123?host=remote" }, [])).toBe(false);
    expect(uiFixtureTargetOk({ CLICKHOUSE_URL: "http://localhost:8123/?database=x" }, [])).toBe(false);
  });
});
