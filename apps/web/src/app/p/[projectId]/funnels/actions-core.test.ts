import { describe, expect, it } from "vitest";
import type { FunnelDef } from "../../../../server/analytics/funnels";
import { getDb } from "../../../../server/db/client";
import { projects } from "../../../../server/db/schema";
import { createFunnel, getDefaultFunnel, getFunnel, listFunnels } from "../../../../server/funnels-store";
import { createFunnelCore, deleteFunnelCore, setDefaultFunnelCore, updateFunnelCore } from "./actions-core";

async function makeProject() {
  const [p] = await getDb().insert(projects).values({ name: "funnel-actions-test" }).returning();
  return p.id;
}

const input: FunnelDef = {
  name: "Search to save",
  steps: [
    { kind: "tool", tool: "search_trips" },
    { kind: "tool", tool: "save_itinerary" },
  ],
  windowKind: "session",
  windowDays: 7,
};

describe("funnel actions", () => {
  it("actions refuse writes when canWrite is false", async () => {
    const projectId = await makeProject();
    const existing = await createFunnel(projectId, input);

    expect(await createFunnelCore({ canWrite: false, projectId, input })).toEqual({ ok: false, error: "read-only" });
    expect(
      await updateFunnelCore({ canWrite: false, projectId, input: { id: existing.id, def: { ...input, name: "X" } } }),
    ).toEqual({ ok: false, error: "read-only" });
    expect(await deleteFunnelCore({ canWrite: false, projectId, input: { id: existing.id } })).toEqual({
      ok: false,
      error: "read-only",
    });

    const all = await listFunnels(projectId);
    expect(all).toHaveLength(1);
    expect(all[0].name).toBe("Search to save");
  });

  it("create validates with FunnelDefSchema and stores the funnel", async () => {
    const projectId = await makeProject();
    const bad = await createFunnelCore({ canWrite: true, projectId, input: { ...input, steps: [input.steps[0]] } });
    expect(bad).toMatchObject({ ok: false, error: "invalid" });
    expect(await createFunnelCore({ canWrite: true, projectId, input: "nope" })).toMatchObject({
      ok: false,
      error: "invalid",
    });
    expect(await listFunnels(projectId)).toEqual([]);

    const r = await createFunnelCore({ canWrite: true, projectId, input });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) throw new Error("unreachable");
    expect(await getFunnel(projectId, r.id)).toMatchObject({ name: "Search to save" });
  });

  it("update and delete only touch funnels of the given project", async () => {
    const projectId = await makeProject();
    const otherId = await makeProject();
    const theirs = await createFunnel(otherId, input);

    expect(
      await updateFunnelCore({ canWrite: true, projectId, input: { id: theirs.id, def: { ...input, name: "Mine" } } }),
    ).toEqual({ ok: false, error: "not-found" });
    expect(await deleteFunnelCore({ canWrite: true, projectId, input: { id: theirs.id } })).toEqual({
      ok: false,
      error: "not-found",
    });
    expect(await getFunnel(otherId, theirs.id)).toMatchObject({ name: "Search to save" });

    const mine = await createFunnel(projectId, input);
    expect(
      await updateFunnelCore({ canWrite: true, projectId, input: { id: mine.id, def: { ...input, name: "" } } }),
    ).toMatchObject({ ok: false, error: "invalid" });
    expect(
      await updateFunnelCore({ canWrite: true, projectId, input: { id: mine.id, def: { ...input, name: "Renamed" } } }),
    ).toEqual({ ok: true, id: mine.id });
    expect(await getFunnel(projectId, mine.id)).toMatchObject({ name: "Renamed" });
    expect(await deleteFunnelCore({ canWrite: true, projectId, input: { id: mine.id } })).toEqual({ ok: true, id: mine.id });
    expect(await getFunnel(projectId, mine.id)).toBeNull();
  });

  it("setDefaultFunnel is refused when read-only (sample project) and moves the default otherwise", async () => {
    const projectId = await makeProject();
    const first = await createFunnel(projectId, input);
    const second = await createFunnel(projectId, { ...input, name: "Second" });
    expect(await setDefaultFunnelCore({ canWrite: false, projectId, input: { id: second.id } })).toEqual({
      ok: false,
      error: "read-only",
    });
    expect((await getDefaultFunnel(projectId))?.id).toBe(first.id);
    expect(await setDefaultFunnelCore({ canWrite: true, projectId, input: { id: second.id } })).toEqual({
      ok: true,
      id: second.id,
    });
    expect((await getDefaultFunnel(projectId))?.id).toBe(second.id);
    expect(await setDefaultFunnelCore({ canWrite: true, projectId, input: { id: "nope" } })).toEqual({
      ok: false,
      error: "not-found",
    });
  });
});
