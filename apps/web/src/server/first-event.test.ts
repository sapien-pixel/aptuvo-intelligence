import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "./db/client";
import { projects } from "./db/schema";
import { firstEventAt } from "./first-event";
import { handleIngest } from "./ingest/handle-ingest";
import { createProjectKey } from "./keys";

let projectId: string;
let key: string;

beforeEach(async () => {
  const [p] = await getDb().insert(projects).values({ name: "first-event-test" }).returning();
  projectId = p.id;
  key = await createProjectKey(projectId);
});

const toolCall = (synthetic: boolean) => ({
  event_id: crypto.randomUUID(),
  type: "tool_call",
  timestamp: "2026-11-20T00:00:00Z",
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon",
  client: "claude",
  client_name: "c",
  client_version: "1",
  sdk_version: "0",
  is_synthetic: synthetic,
  tool_name: "search",
  args: "{}",
  intent_hint: null,
  duration_ms: 5,
  is_error: false,
  error_message: null,
  result_size: 1,
});

async function ingest(now: Date, ...events: ReturnType<typeof toolCall>[]) {
  const r = await handleIngest({
    authorization: `Bearer ${key}`,
    bodyText: JSON.stringify({ schema_version: 1, events }),
    now,
  });
  expect(r.body).toMatchObject({ rejected: [] });
}

describe("firstEventAt", () => {
  it("is null for a project with no events", async () => {
    expect(await firstEventAt(projectId)).toBeNull();
  });

  it("ignores synthetic events", async () => {
    await ingest(new Date("2026-11-20T01:00:00Z"), toolCall(true));
    expect(await firstEventAt(projectId)).toBeNull();
  });

  it("returns the earliest receive time of non-synthetic events", async () => {
    await ingest(new Date("2026-11-20T02:00:00Z"), toolCall(false));
    await ingest(new Date("2026-11-20T01:00:00Z"), toolCall(false));
    expect(await firstEventAt(projectId)).toBe("2026-11-20T01:00:00.000Z");
  });
});
