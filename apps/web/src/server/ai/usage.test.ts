import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { aiUsage, projects } from "../db/schema";
import { DAILY_TOKEN_BUDGET } from "../intents/constants";
import { estimateCostUsd, recordUsage, remainingBudget, todayUtc } from "./usage";

async function makeProject() {
  const [p] = await getDb().insert(projects).values({ name: "ai-usage-test" }).returning();
  return p.id;
}

describe("ai usage", () => {
  it("estimateCostUsd prices $0.10/MTok in and $0.50/MTok out", () => {
    expect(estimateCostUsd(1_000_000, 1_000_000)).toBeCloseTo(0.6, 10);
  });

  it("todayUtc is a YYYY-MM-DD string", () => {
    expect(todayUtc()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("recordUsage accumulates per project and day; remainingBudget reflects it", async () => {
    const pid = await makeProject();
    expect(await remainingBudget(pid, "2026-01-01")).toBe(DAILY_TOKEN_BUDGET);
    await recordUsage(pid, 100, 50, "2026-01-01");
    await recordUsage(pid, 10, 5, "2026-01-01");
    await recordUsage(pid, 1, 1, "2026-01-02");
    const [row] = await getDb()
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.projectId, pid));
    expect(row).toBeDefined();
    expect(await remainingBudget(pid, "2026-01-01")).toBe(DAILY_TOKEN_BUDGET - 165);
    expect(await remainingBudget(pid, "2026-01-02")).toBe(DAILY_TOKEN_BUDGET - 2);
  });
});
