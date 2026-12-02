import { describe, expect, it } from "vitest";
import { getDb, postgresOptions } from "./client";
import { funnels, projects } from "./schema";

describe("postgresOptions", () => {
  it("does not enable ssl for local hosts", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const o = postgresOptions(`postgres://u:p@${host}:5432/db`);
      expect(o.ssl).toBeUndefined();
      expect(o.prepare).toBeUndefined();
      expect(o.max).toBe(5);
    }
  });

  it("enables ssl and disables prepared statements for the Neon pooler", () => {
    const o = postgresOptions("postgres://u:p@ep-cool-123-pooler.us-east-1.aws.neon.tech/db?sslmode=require");
    expect(o).toEqual({ ssl: "require", max: 5, prepare: false });
  });

  it("enables ssl for other remote hosts", () => {
    const o = postgresOptions("postgres://u:p@db.example.com:5432/db");
    expect(o).toEqual({ ssl: "require", max: 5 });
  });
});

describe("funnels default", () => {
  it("allows only one default funnel per project (unique violation on a second)", async () => {
    const db = getDb();
    const [p] = await db.insert(projects).values({ name: "default-funnel-test" }).returning();
    const f = { projectId: p.id, name: "f", steps: [], isDefault: true };
    await db.insert(funnels).values(f);
    await expect(db.insert(funnels).values(f)).rejects.toThrow();
    await db.insert(funnels).values({ ...f, isDefault: false });
  });
});
