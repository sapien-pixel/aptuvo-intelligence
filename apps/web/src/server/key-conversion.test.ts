import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "./db/client";
import { projects } from "./db/schema";
import { getKeyConversion, setKeyConversion, trackEventNames } from "./key-conversion";
import { newProject, track, toolCall } from "./analytics/test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];
const now = () => new Date().toISOString();
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("key-conversion-test"));
});

describe("key conversion", () => {
  it("getKeyConversion returns the stored name with auto=false", async () => {
    await ingest([track({ name: "a", timestamp: now() }), track({ name: "b", timestamp: now() })]);
    await setKeyConversion(projectId, "b");
    expect(await getKeyConversion(projectId)).toEqual({ name: "b", auto: false });
    const [row] = await getDb().select().from(projects).where(eq(projects.id, projectId));
    expect(row.keyConversionEvent).toBe("b");
  });

  it("getKeyConversion auto-picks the only track name sent in the last 90 days", async () => {
    await ingest([
      track({ name: "signed_up", timestamp: now() }),
      track({ name: "signed_up", timestamp: now() }),
      track({ name: "ancient", timestamp: daysAgo(120) }),
      toolCall({ timestamp: now() }),
    ]);
    expect(await getKeyConversion(projectId)).toEqual({ name: "signed_up", auto: true });
  });

  it("getKeyConversion returns null when several names exist and none is stored", async () => {
    await ingest([track({ name: "a", timestamp: now() }), track({ name: "b", timestamp: now() })]);
    expect(await getKeyConversion(projectId)).toEqual({ name: null, auto: false });
  });

  it("getKeyConversion returns null when there are no track events", async () => {
    expect(await getKeyConversion(projectId)).toEqual({ name: null, auto: false });
  });

  it("trackEventNames orders by count desc, last 90 days only", async () => {
    await ingest([
      track({ name: "rare", timestamp: now() }),
      track({ name: "common", timestamp: now() }),
      track({ name: "common", timestamp: now() }),
      track({ name: "ancient", timestamp: daysAgo(120) }),
    ]);
    expect(await trackEventNames(projectId)).toEqual(["common", "rare"]);
  });
});
