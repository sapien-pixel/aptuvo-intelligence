import { expect } from "vitest";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { handleIngest } from "../ingest/handle-ingest";
import { createProjectKey } from "../keys";

/** Test-only helpers: a fresh project plus event builders sent through the real ingest path. */
export type Ev = Record<string, unknown>;

export async function newProject(name = "analytics-test") {
  const [p] = await getDb().insert(projects).values({ name }).returning();
  const key = await createProjectKey(p.id);
  async function ingest(events: Ev[]) {
    const r = await handleIngest({
      authorization: `Bearer ${key}`,
      bodyText: JSON.stringify({ schema_version: 1, events }),
    });
    expect(r.body).toMatchObject({ rejected: [] });
  }
  return { projectId: p.id, ingest };
}

export const ev = (o: Ev = {}): Ev => ({
  event_id: crypto.randomUUID(),
  timestamp: "2026-11-20T00:00:00Z",
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon",
  client: "claude",
  client_name: "c",
  client_version: "1",
  sdk_version: "0",
  is_synthetic: false,
  ...o,
});

export const toolCall = (o: Ev = {}): Ev =>
  ev({
    type: "tool_call",
    tool_name: "search",
    args: "{}",
    intent_hint: null,
    duration_ms: 5,
    is_error: false,
    error_message: null,
    result_size: 1,
    ...o,
  });

export const track = (o: Ev = {}): Ev => ev({ type: "track", name: "signed_up", properties: {}, ...o });
