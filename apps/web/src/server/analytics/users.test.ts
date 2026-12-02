import { beforeEach, describe, expect, it } from "vitest";
import type { AnalyticsFilters } from "./filters";
import { ev, newProject, toolCall, track } from "./test-fixtures";
import { listUsers } from "./users";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("users-test"));
});

// Range: 2026-11-15 .. 2026-11-21 (UTC).
const filters = (o: Partial<AnalyticsFilters & { includeAnonymous: boolean }> = {}) => ({
  projectId,
  from: new Date("2026-11-15T00:00:00Z"),
  to: new Date("2026-11-22T00:00:00Z"),
  client: "all" as const,
  includeSynthetic: true,
  includeAnonymous: false,
  ...o,
});
const u = (id: string) => ({ user_id: id, anonymous_id: `anon_${id}` });
const identify = (id: string, traits: Record<string, unknown>, timestamp: string) =>
  ev({ ...u(id), type: "identify", traits, timestamp });

describe("listUsers", () => {
  it("listUsers: traits from latest identify, first/last seen, sessions in range, conversions, primary client", async () => {
    await ingest([
      // u1: one session before the range (chatgpt), two in range (claude), a conversion in range.
      toolCall({ ...u("u1"), client: "chatgpt", timestamp: "2026-11-01T10:00:00Z" }),
      identify("u1", { plan: "free" }, "2026-11-16T09:59:00Z"),
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      identify("u1", { plan: "pro" }, "2026-11-16T10:00:30Z"),
      toolCall({ ...u("u1"), timestamp: "2026-11-18T12:00:00Z" }),
      track({ ...u("u1"), timestamp: "2026-11-18T12:01:00Z" }),
      track({ ...u("u1"), timestamp: "2026-11-10T12:01:00Z" }), // outside the range
      // u2: later activity, no identify, no conversions.
      toolCall({ ...u("u2"), client: "chatgpt", timestamp: "2026-11-20T08:00:00Z" }),
    ]);

    const users = await listUsers(filters());
    expect(users.map((x) => x.actor)).toEqual(["u2", "u1"]);
    expect(users[0]).toMatchObject({
      userId: "u2", traits: {}, sessions: 1, conversions: 0, primaryClient: "chatgpt",
      firstSeen: "2026-11-20T08:00:00.000Z", lastSeen: "2026-11-20T08:00:00.000Z",
    });
    expect(users[1]).toMatchObject({
      userId: "u1", traits: { plan: "pro" }, sessions: 2, conversions: 1, primaryClient: "claude",
      firstSeen: "2026-11-01T10:00:00.000Z", lastSeen: "2026-11-18T12:00:00.000Z",
    });
  });

  it("listUsers pages with limit/offset in last-seen order", async () => {
    await ingest(["a", "b", "c"].map((id, i) => toolCall({ ...u(id), timestamp: `2026-11-1${6 + i}T10:00:00Z` })));
    expect((await listUsers({ ...filters(), limit: 2, offset: 0 })).map((x) => x.actor)).toEqual(["c", "b"]);
    expect((await listUsers({ ...filters(), limit: 2, offset: 2 })).map((x) => x.actor)).toEqual(["a"]);
  });

  it("listUsers excludes anonymous actors unless includeAnonymous", async () => {
    await ingest([
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ anonymous_id: "visitor", timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ ...u("u3"), timestamp: "2026-11-01T10:00:00Z" }), // no session in range
    ]);
    expect((await listUsers(filters())).map((x) => x.actor)).toEqual(["u1"]);
    const all = await listUsers(filters({ includeAnonymous: true }));
    expect(all.map((x) => [x.actor, x.userId])).toEqual([["visitor", null], ["u1", "u1"]]);
  });
});
