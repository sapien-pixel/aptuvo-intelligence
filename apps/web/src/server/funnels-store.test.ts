import { describe, expect, it } from "vitest";
import type { FunnelDef } from "./analytics/funnels";
import { getDb } from "./db/client";
import { projects } from "./db/schema";
import {
  createFunnel,
  deleteFunnel,
  getDefaultFunnel,
  getFunnel,
  listFunnels,
  seedDefaultFunnel,
  setDefaultFunnel,
  updateFunnel,
} from "./funnels-store";

async function makeProject() {
  const [p] = await getDb().insert(projects).values({ name: "funnels-store-test" }).returning();
  return p.id;
}

const def = (name = "F"): FunnelDef => ({
  name,
  steps: [
    { kind: "tool", tool: "a" },
    { kind: "widget", widgetId: "w", action: "save" },
    { kind: "track", name: "signed_up" },
  ],
  windowKind: "user",
  windowDays: 3,
});

describe("funnels store", () => {
  it("creates, reads, lists, updates and deletes a funnel within its project", async () => {
    const pid = await makeProject();
    const other = await makeProject();
    const f = await createFunnel(pid, def("First"));
    expect(f.id).toMatch(/^fnl_/);
    expect(f).toMatchObject({ projectId: pid, ...def("First") });

    expect(await getFunnel(pid, f.id)).toMatchObject(def("First"));
    expect(await getFunnel(other, f.id)).toBeNull();
    await createFunnel(pid, def("Second"));
    expect((await listFunnels(pid)).map((x) => x.name)).toEqual(["First", "Second"]);
    expect(await listFunnels(other)).toEqual([]);

    expect(await updateFunnel(other, f.id, def("Hijack"))).toBeNull();
    const u = await updateFunnel(pid, f.id, { ...def("Renamed"), windowKind: "session" });
    expect(u).toMatchObject({ name: "Renamed", windowKind: "session" });
    expect(u!.updatedAt.getTime()).toBeGreaterThanOrEqual(f.updatedAt.getTime());

    expect(await deleteFunnel(other, f.id)).toBe(false);
    expect(await deleteFunnel(pid, f.id)).toBe(true);
    expect(await getFunnel(pid, f.id)).toBeNull();
  });

  it("seedDefaultFunnel is idempotent", async () => {
    const pid = await makeProject();
    await Promise.all([seedDefaultFunnel(pid), seedDefaultFunnel(pid)]);
    await seedDefaultFunnel(pid);
    const all = await listFunnels(pid);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      name: "Search → Details → Save → Sign up",
      steps: [
        { kind: "tool", tool: "search_trips" },
        { kind: "tool", tool: "get_trip_details" },
        { kind: "tool", tool: "save_itinerary" },
        { kind: "track", name: "signed_up" },
      ],
      windowKind: "session",
      windowDays: 7,
    });

    // A project that already has a funnel gets no default.
    const own = await makeProject();
    await createFunnel(own, def("Mine"));
    await seedDefaultFunnel(own);
    expect((await listFunnels(own)).map((x) => x.name)).toEqual(["Mine"]);
  });
});

describe("default funnel", () => {
  const defaults = async (pid: string) => (await listFunnels(pid)).filter((f) => f.isDefault);

  it("makes the first funnel of a project the default", async () => {
    const pid = await makeProject();
    const first = await createFunnel(pid, def("First"));
    const second = await createFunnel(pid, def("Second"));
    expect(first.isDefault).toBe(true);
    expect(second.isDefault).toBe(false);
    expect((await getDefaultFunnel(pid))?.id).toBe(first.id);
    expect(await getDefaultFunnel(await makeProject())).toBeNull();
  });

  it("setDefaultFunnel moves the default and leaves exactly one", async () => {
    const pid = await makeProject();
    await createFunnel(pid, def("First"));
    const second = await createFunnel(pid, def("Second"));
    expect(await setDefaultFunnel(pid, second.id)).toBe(true);
    expect((await defaults(pid)).map((f) => f.id)).toEqual([second.id]);
    expect(await setDefaultFunnel(pid, "fnl_missing")).toBe(false);
    expect((await defaults(pid)).map((f) => f.id)).toEqual([second.id]);
    expect(await setDefaultFunnel(await makeProject(), second.id)).toBe(false);
  });

  it("deleting the default promotes the oldest remaining funnel", async () => {
    const pid = await makeProject();
    const first = await createFunnel(pid, def("First"));
    const second = await createFunnel(pid, def("Second"));
    await createFunnel(pid, def("Third"));
    expect(await deleteFunnel(pid, first.id)).toBe(true);
    expect((await defaults(pid)).map((f) => f.id)).toEqual([second.id]);
  });

  it("seedDefaultFunnel creates the default funnel", async () => {
    const pid = await makeProject();
    await seedDefaultFunnel(pid);
    expect((await defaults(pid)).length).toBe(1);
  });
});
