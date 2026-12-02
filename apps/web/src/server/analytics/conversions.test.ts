import { getClickHouse } from "../clickhouse";
import { beforeEach, describe, expect, it } from "vitest";
import { getConversions, getKeyConversionDaily } from "./conversions";
import type { AnalyticsFilters } from "./filters";
import { newProject, toolCall, track } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("conversions-test"));
});

// Range: 7 UTC days, 2026-11-15 .. 2026-11-21.
const filters = (o: Partial<AnalyticsFilters> = {}): AnalyticsFilters => ({
  projectId,
  from: new Date("2026-11-15T00:00:00Z"),
  to: new Date("2026-11-22T00:00:00Z"),
  client: "all",
  includeSynthetic: true,
  ...o,
});
const u = (id: string) => ({ user_id: id, anonymous_id: `anon_${id}` });
const split = (chatgpt: number, claude: number, other: number, unattributed: number) => [
  { client: "chatgpt", count: chatgpt },
  { client: "claude", count: claude },
  { client: "other", count: other },
  { client: "unattributed", count: unattributed },
];

describe("getConversions", () => {
  it("conversions: count, unique users, rate over identified active users", async () => {
    await ingest([
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ ...u("u2"), timestamp: "2026-11-17T10:00:00Z" }),
      toolCall({ ...u("u3"), is_synthetic: true, timestamp: "2026-11-18T10:00:00Z" }),
      toolCall({ anonymous_id: "a4", timestamp: "2026-11-18T10:00:00Z" }), // anonymous: not in the denominator
      track({ ...u("u1"), name: "signed_up", timestamp: "2026-11-16T10:01:00Z" }),
      track({ ...u("u1"), name: "signed_up", timestamp: "2026-11-16T10:02:00Z" }),
      track({ ...u("u2"), name: "signed_up", timestamp: "2026-11-17T10:01:00Z" }),
      track({ ...u("u1"), name: "purchased", timestamp: "2026-11-16T10:03:00Z" }),
      track({ ...u("u1"), name: "purchased", timestamp: "2026-11-10T10:00:00Z" }), // before the range
      track({ anonymous_id: "a4", name: "signed_up", timestamp: "2026-11-18T10:01:00Z" }), // no user_id
      track({ ...u("u3"), name: "synthetic", is_synthetic: true, timestamp: "2026-11-18T10:01:00Z" }),
    ]);

    const c = await getConversions(filters());
    expect(c.identifiedActive).toBe(3);
    expect(c.events).toEqual([
      { name: "signed_up", count: 3, users: 2, rate: 2 / 3, byClient: split(0, 3, 0, 0), byIntent: [{ intentId: "", count: 3 }] },
      { name: "purchased", count: 1, users: 1, rate: 1 / 3, byClient: split(0, 1, 0, 0), byIntent: [{ intentId: "", count: 1 }] },
      { name: "synthetic", count: 1, users: 1, rate: 1 / 3, byClient: split(0, 1, 0, 0), byIntent: [{ intentId: "", count: 1 }] },
    ]);

    const real = await getConversions(filters({ includeSynthetic: false }));
    expect(real.events.map((e) => e.name)).toEqual(["signed_up", "purchased"]);
  });

  it("conversion client comes from the placed session, else the 7-day attributed session, else unattributed", async () => {
    await ingest([
      // Placed: claude session 10:00-11:00 contains 10:50; the later-starting chatgpt session
      // (10:05, window until 10:35) doesn't, so the placed claude session wins.
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:25:00Z" }),
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:50:00Z" }),
      toolCall({ ...u("u1"), timestamp: "2026-11-16T11:00:00Z" }),
      toolCall({ ...u("u1"), client: "chatgpt", timestamp: "2026-11-16T10:05:00Z" }),
      track({ ...u("u1"), name: "placed", timestamp: "2026-11-16T10:50:30Z" }),
      // Unplaced, attributed to the latest session within 7 days (chatgpt, 11-17).
      toolCall({ ...u("u2"), client: "chatgpt", timestamp: "2026-11-17T10:00:00Z" }),
      track({ ...u("u2"), name: "attributed", timestamp: "2026-11-18T10:00:00Z" }),
      // No session within 7 days: unattributed.
      toolCall({ ...u("u3"), timestamp: "2026-11-01T10:00:00Z" }),
      track({ ...u("u3"), name: "unattributed", timestamp: "2026-11-16T10:00:00Z" }),
    ]);

    const c = await getConversions(filters());
    const byName = Object.fromEntries(c.events.map((e) => [e.name, e.byClient]));
    expect(byName).toEqual({
      placed: split(0, 1, 0, 0),
      attributed: split(1, 0, 0, 0),
      unattributed: split(0, 0, 0, 1),
    });

    // The client filter keeps conversions credited to that client; the denominator is that client's users.
    const chatgpt = await getConversions(filters({ client: "chatgpt" }));
    expect(chatgpt.identifiedActive).toBe(2);
    expect(chatgpt.events).toEqual([{ name: "attributed", count: 1, users: 1, rate: 1 / 2, byClient: split(1, 0, 0, 0), byIntent: [{ intentId: "", count: 1 }] }]);
  });

  it("empty project: conversions has no events and rate null", async () => {
    // A conversion with no identified active user: rate is null rather than a division by zero.
    await ingest([track({ ...u("u9"), name: "orphan", timestamp: "2026-11-16T10:00:00Z" })]);
    const c = await getConversions(filters());
    expect(c.identifiedActive).toBe(0);
    expect(c.events).toEqual([{ name: "orphan", count: 1, users: 1, rate: null, byClient: split(0, 0, 0, 1), byIntent: [{ intentId: "", count: 1 }] }]);

    ({ projectId, ingest } = await newProject("conversions-empty"));
    expect(await getConversions(filters())).toEqual({ identifiedActive: 0, events: [] });
  });

  async function label(firstEventId: string, intentId: string) {
    await getClickHouse().insert({
      table: "session_intents",
      format: "JSONEachRow",
      values: [
        {
          project_id: projectId,
          first_event_id: firstEventId,
          session_id: "x",
          intent_id: intentId,
          goal: "g",
          confidence: 0.9,
          provisional: 0,
          last_event_ms: 0,
          classified_at: "2026-11-21 00:00:00.000",
          model: "m",
        },
      ],
    });
  }

  it("conversions byIntent credits the attributed session's intent", async () => {
    const e1 = crypto.randomUUID();
    const e2 = crypto.randomUUID();
    await ingest([
      toolCall({ ...u("u1"), event_id: e1, timestamp: "2026-11-16T10:00:00Z" }),
      track({ ...u("u1"), timestamp: "2026-11-16T10:01:00Z" }),
      toolCall({ ...u("u2"), event_id: e2, timestamp: "2026-11-16T10:00:00Z" }),
      track({ ...u("u2"), timestamp: "2026-11-16T10:01:00Z" }),
      track({ ...u("u3"), timestamp: "2026-11-16T10:01:00Z" }), // unattributed
    ]);
    await label(e1, "int_a");
    await label(e2, "int_b");
    const c = await getConversions(filters());
    expect(c.events).toHaveLength(1);
    expect(c.events[0].byIntent).toEqual([
      { intentId: "", count: 1 },
      { intentId: "int_a", count: 1 },
      { intentId: "int_b", count: 1 },
    ]);
    const only = await getConversions(filters({ intentIds: ["int_a", "int_b"] }));
    expect(only.events[0].count).toBe(2);
    expect(only.events[0].byIntent.map((i) => i.intentId)).toEqual(["int_a", "int_b"]);
  });

  it("conversions synthetic=0 drops conversions credited to a synthetic session", async () => {
    await ingest([
      toolCall({ ...u("u1"), is_synthetic: true, timestamp: "2026-11-16T10:00:00Z" }),
      track({ ...u("u1"), name: "from_synthetic", timestamp: "2026-11-16T10:01:00Z" }), // track itself not flagged
      toolCall({ ...u("u2"), timestamp: "2026-11-16T10:00:00Z" }),
      track({ ...u("u2"), name: "from_real", timestamp: "2026-11-16T10:01:00Z" }),
      track({ ...u("u9"), name: "orphan_synth", is_synthetic: true, timestamp: "2026-11-16T10:01:00Z" }),
      track({ ...u("u8"), name: "orphan_real", timestamp: "2026-11-16T10:01:00Z" }),
    ]);
    const real = await getConversions(filters({ includeSynthetic: false }));
    expect(real.events.map((e) => e.name).sort()).toEqual(["from_real", "orphan_real"]);
    const all = await getConversions(filters());
    expect(all.events).toHaveLength(4);
  });

  it("conversions returns at most 50 event names", async () => {
    await ingest([
      toolCall({ ...u("u1"), timestamp: "2026-11-16T10:00:00Z" }),
      ...Array.from({ length: 60 }, (_, i) =>
        track({ ...u("u1"), name: `e${String(i).padStart(2, "0")}`, timestamp: "2026-11-16T10:01:00Z" }),
      ),
    ]);
    expect((await getConversions(filters())).events).toHaveLength(50);
  });

  it("getKeyConversionDaily counts one name per UTC day and honours the client filter", async () => {
    await ingest([
      toolCall({ ...u("u1"), client: "claude", timestamp: "2026-11-15T10:00:00Z" }),
      toolCall({ ...u("u2"), client: "chatgpt", timestamp: "2026-11-17T10:00:00Z" }),
      track({ ...u("u1"), client: "claude", name: "signed_up", timestamp: "2026-11-15T10:01:00Z" }),
      track({ ...u("u2"), client: "chatgpt", name: "signed_up", timestamp: "2026-11-17T10:01:00Z" }),
      track({ ...u("u2"), client: "chatgpt", name: "signed_up", timestamp: "2026-11-17T10:02:00Z" }),
      track({ ...u("u1"), client: "claude", name: "purchased", timestamp: "2026-11-15T10:03:00Z" }),
    ]);
    const to = new Date("2026-11-19T00:00:00Z");
    expect(await getKeyConversionDaily(filters({ to }), "signed_up")).toEqual([
      { day: "2026-11-15", count: 1 },
      { day: "2026-11-16", count: 0 },
      { day: "2026-11-17", count: 2 },
      { day: "2026-11-18", count: 0 },
    ]);
    expect((await getKeyConversionDaily(filters({ to, client: "claude" }), "signed_up")).map((d) => d.count)).toEqual([
      1, 0, 0, 0,
    ]);
  });
});
