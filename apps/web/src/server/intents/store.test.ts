import { describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { MAX_ACTIVE_INTENTS } from "./constants";
import { createIntents, listIntents } from "./store";

async function makeProject() {
  const [p] = await getDb().insert(projects).values({ name: "store-test" }).returning();
  return p.id;
}

describe("intents store", () => {
  it("createIntents folds 'Find cheap flights' and 'find cheap flights!' into one", async () => {
    const projectId = await makeProject();
    const [a] = await createIntents(projectId, [{ label: "Find cheap flights", description: "d1" }], "claude");
    const created = await createIntents(
      projectId,
      [
        { label: "find cheap flights!", description: "d2" },
        { label: "Book a hotel", description: "d3" },
        { label: "book  a hotel.", description: "d4" },
      ],
      "claude",
    );
    expect(created.map((i) => i.label)).toEqual(["Find cheap flights", "Book a hotel"]);
    expect(created[0]!.id).toBe(a!.id);
    const all = await listIntents(projectId);
    expect(all.map((i) => i.label)).toEqual(["Find cheap flights", "Book a hotel"]);
    expect(all[0]).toMatchObject({ description: "d1", mergedInto: null, createdBy: "claude" });
  });

  it("createIntents stops at MAX_ACTIVE_INTENTS", async () => {
    const projectId = await makeProject();
    const items = Array.from({ length: MAX_ACTIVE_INTENTS + 5 }, (_, i) => ({ label: `Intent ${i}`, description: "" }));
    const created = await createIntents(projectId, items, "claude");
    expect(created).toHaveLength(MAX_ACTIVE_INTENTS);
    expect(await listIntents(projectId)).toHaveLength(MAX_ACTIVE_INTENTS);
    expect(await createIntents(projectId, [{ label: "One more", description: "" }], "user")).toEqual([]);
    // an existing label still resolves at the cap
    const [again] = await createIntents(projectId, [{ label: "intent 3", description: "" }], "claude");
    expect(again?.label).toBe("Intent 3");
  });
});
