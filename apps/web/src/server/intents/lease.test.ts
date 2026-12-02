import { describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { acquireLease, acquireLeaseToken, releaseLease } from "./lease";

describe("labelling lease", () => {
  it("a second acquireLease fails while the first is held and succeeds after expiry", async () => {
    const [p] = await getDb().insert(projects).values({ name: "lease-test" }).returning();
    expect(await acquireLease(p.id, 300)).toBe(true);
    expect(await acquireLease(p.id, 300)).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(await acquireLease(p.id)).toBe(true);
    expect(await acquireLease(p.id)).toBe(false);
    await releaseLease(p.id);
    expect(await acquireLease(p.id)).toBe(true);
  });

  it("a release with an expired holder's token keeps the lease another run took since", async () => {
    const [p] = await getDb().insert(projects).values({ name: "lease-test" }).returning();
    const a = await acquireLeaseToken(p.id, 200);
    expect(a).not.toBeNull();
    expect(a!.expiresAtMs).toBeGreaterThan(Date.now() - 1000);
    await new Promise((r) => setTimeout(r, 300));
    const b = await acquireLeaseToken(p.id);
    expect(b).not.toBeNull();
    await releaseLease(p.id, a!.token);
    expect(await acquireLease(p.id)).toBe(false);
    await releaseLease(p.id, b!.token);
    expect(await acquireLease(p.id)).toBe(true);
  });
});
