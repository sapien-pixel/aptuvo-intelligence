import { describe, expect, it, vi } from "vitest";
import { createFakeIntentClaude } from "../ai/fake-claude";
import { newProject, toolCall } from "../analytics/test-fixtures";
import { createIntents } from "../intents/store";
import { getInsights, refreshInsights, refreshInsightsOnView } from "./store";

describe("insights store", () => {
  it("refreshInsights returns 'fresh' when today's row exists and 'cooldown' within 600 s of a forced write", async () => {
    const { projectId } = await newProject("insights-store");
    const now = new Date("2026-11-22T12:00:00Z");
    const at = (ms: number) => new Date(now.getTime() + ms);

    expect(await getInsights(projectId, "2026-11-22")).toBeNull();
    expect(await refreshInsights({ claude: null }, projectId, { now })).toBe("written");
    const row = await getInsights(projectId, "2026-11-22");
    expect(row).toMatchObject({ writtenBy: "template", payload: { state: "too_little_data", cards: [] } });
    expect(row!.createdAt.getTime()).toBe(now.getTime());

    expect(await refreshInsights({ claude: null }, projectId, { now: at(60_000) })).toBe("fresh");
    expect(await refreshInsights({ claude: null }, projectId, { now: at(599_999), force: true })).toBe("cooldown");
    expect(await refreshInsights({ claude: null }, projectId, { now: at(600_000), force: true })).toBe("written");
    expect((await getInsights(projectId, "2026-11-22"))!.createdAt.getTime()).toBe(at(600_000).getTime());

    // A new day writes a new row without force.
    expect(await refreshInsights({ claude: null }, projectId, { now: at(86_400_000) })).toBe("written");
    expect(await getInsights(projectId, "2026-11-23")).not.toBeNull();
  });

  it("rewrite replaces today's row regardless of an existing row and the Refresh-now cooldown", async () => {
    const { projectId } = await newProject("insights-rewrite");
    const now = new Date("2026-11-22T12:00:00Z");
    expect(await refreshInsights({ claude: null }, projectId, { now })).toBe("written");
    const later = new Date(now.getTime() + 1_000);
    expect(await refreshInsights({ claude: null }, projectId, { now: later, rewrite: true })).toBe("written");
    expect((await getInsights(projectId, "2026-11-22"))!.createdAt.getTime()).toBe(later.getTime());
  });
});

describe("refreshInsightsOnView", () => {
  const NOW = new Date("2026-11-22T12:00:00Z");
  const claude = createFakeIntentClaude();

  async function projectWithUnlabelled(o: { intents: boolean; startedAt: string }) {
    const p = await newProject("insights-on-view");
    await p.ingest([toolCall({ anonymous_id: "a", timestamp: o.startedAt })]);
    if (o.intents) await createIntents(p.projectId, [{ label: "Plan a trip", description: "" }], "claude");
    return p.projectId;
  }

  it("does not write while sessions inside the window still wait for labels", async () => {
    const projectId = await projectWithUnlabelled({ intents: true, startedAt: "2026-11-21T08:00:00Z" });
    const write = vi.fn();
    expect(await refreshInsightsOnView({ claude, write }, projectId, NOW)).toBe("pending");
    expect(write).not.toHaveBeenCalled();
    expect(await getInsights(projectId, "2026-11-22")).toBeNull();
  });

  it("writes when the only pending sessions started today (after the window)", async () => {
    const projectId = await projectWithUnlabelled({ intents: true, startedAt: "2026-11-22T08:00:00Z" });
    expect(await refreshInsightsOnView({ claude }, projectId, NOW)).toBe("written");
  });

  it("writes when labelling cannot catch up: Claude is off, or no intents and too few sessions to seed", async () => {
    const off = await projectWithUnlabelled({ intents: true, startedAt: "2026-11-21T08:00:00Z" });
    expect(await refreshInsightsOnView({ claude: null }, off, NOW)).toBe("written");
    const small = await projectWithUnlabelled({ intents: false, startedAt: "2026-11-21T08:00:00Z" });
    expect(await refreshInsightsOnView({ claude }, small, NOW)).toBe("written");
  });
});
