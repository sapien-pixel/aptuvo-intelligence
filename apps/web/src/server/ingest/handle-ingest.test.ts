import { beforeAll, describe, expect, it, vi } from "vitest";
import { getClickHouse } from "../clickhouse";
import { getDb } from "../db/client";
import { projects } from "../db/schema";
import { createProjectKey } from "../keys";
import { SAMPLE_PROJECT_ID } from "../sample/public";
import { handleIngest, processBody, SAMPLE_REJECTION } from "./handle-ingest";

let projectId: string;
let key: string;
let pubKey: string;

beforeAll(async () => {
  const [p] = await getDb().insert(projects).values({ name: "ingest-test" }).returning();
  projectId = p.id;
  key = await createProjectKey(projectId);
  pubKey = await createProjectKey(projectId, "publishable");
});

const common = () => ({
  event_id: crypto.randomUUID(),
  timestamp: "2026-11-25T11:00:00Z",
  transport_session_id: null,
  user_id: null,
  anonymous_id: "anon",
  client: "claude",
  client_name: "c",
  client_version: "1",
  sdk_version: "0",
  is_synthetic: false,
});
const toolCall = (o: Record<string, unknown> = {}) => ({
  ...common(),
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
const widget = (type: "widget_view" | "widget_action") => ({
  ...common(),
  type,
  widget_id: "w1",
  action: type === "widget_action" ? "click" : null,
  properties: {},
});
const sessionStart = () => ({ ...common(), type: "session_start" });

const body = (events: unknown[]) => JSON.stringify({ schema_version: 1, events });
const req = (events: unknown[]) => ({ authorization: `Bearer ${key}`, bodyText: body(events) });

async function q<T>(query: string): Promise<T[]> {
  const rs = await getClickHouse().query({
    query,
    query_params: { p: projectId },
    format: "JSONEachRow",
  });
  return rs.json<T>();
}
const countEvents = async () =>
  Number((await q<{ n: string }>("SELECT count() n FROM events WHERE project_id={p:String}"))[0].n);

describe("handleIngest", () => {
  it("inserts valid events and reports accepted count", async () => {
    const before = await countEvents();
    const r = await handleIngest(req([toolCall(), sessionStart()]));
    expect(r).toEqual({ status: 200, body: { accepted: 2, rejected: [] } });
    expect((await countEvents()) - before).toBe(2);
  });

  it("rejects bad events individually and records them", async () => {
    const r = await handleIngest(req([toolCall(), { type: "tool_call" }]));
    expect(r.body).toMatchObject({ accepted: 1, rejected: [{ index: 1 }] });
    const rows = await q<{ n: string }>(
      "SELECT sum(count) n FROM ingest_rejections WHERE project_id={p:String}",
    );
    expect(Number(rows[0].n)).toBeGreaterThanOrEqual(1);
  });

  it("401 for a missing or unknown key", async () => {
    expect((await handleIngest({ authorization: null, bodyText: body([toolCall()]) })).status).toBe(401);
    const bad = await handleIngest({
      authorization: "Bearer trib_pk_" + "z".repeat(32),
      bodyText: body([toolCall()]),
    });
    expect(bad.status).toBe(401);
  });

  it("413 for a body over 1 MB", async () => {
    const r = await handleIngest({ authorization: `Bearer ${key}`, bodyText: "x".repeat(1_048_577) });
    expect(r.status).toBe(413);
  });

  it("400 for non-JSON and for invalid batch shape", async () => {
    expect((await handleIngest({ authorization: `Bearer ${key}`, bodyText: "{nope" })).status).toBe(400);
    expect((await handleIngest({ ...req([]) })).status).toBe(400);
  });

  it("dedupes a retried batch by event_id", async () => {
    const batch = [toolCall({ timestamp: "2026-11-24T10:00:00Z" })];
    await handleIngest(req(batch));
    await handleIngest(req(batch));
    const id = (batch[0] as { event_id: string }).event_id;
    const rows = await q<{ n: string }>(
      `SELECT count() n FROM events FINAL WHERE project_id={p:String} AND event_id='${id}'`,
    );
    expect(Number(rows[0].n)).toBe(1);
  });

  it("clamps timestamps more than 5 minutes in the future", async () => {
    const e = toolCall({ timestamp: "2026-11-25T18:00:00Z" });
    await handleIngest({ ...req([e]), now: new Date("2026-11-25T12:00:00Z") });
    const rows = await q<{ t: string }>(
      `SELECT toString(timestamp) t FROM events WHERE project_id={p:String} AND event_id='${e.event_id}'`,
    );
    expect(rows[0].t).toBe("2026-11-25 12:00:00.000");
  });

  it("stores flag fields and reads them back from ClickHouse", async () => {
    const flagged = toolCall({
      unknown_tool: true,
      suspect_fabricated_id: true,
      fabricated_arg: "order_id",
    });
    const plain = toolCall();
    const r = await handleIngest(req([flagged, plain]));
    expect(r.body).toEqual({ accepted: 2, rejected: [] });
    const rows = await q<{
      event_id: string;
      unknown_tool: boolean;
      suspect_fabricated_id: boolean;
      fabricated_arg: string | null;
    }>(
      `SELECT event_id, unknown_tool, suspect_fabricated_id, fabricated_arg FROM events WHERE project_id={p:String} AND event_id IN ('${flagged.event_id}','${plain.event_id}')`,
    );
    const byId = new Map(rows.map((x) => [x.event_id, x]));
    expect(byId.get(flagged.event_id)).toMatchObject({
      unknown_tool: true,
      suspect_fabricated_id: true,
      fabricated_arg: "order_id",
    });
    expect(byId.get(plain.event_id)).toMatchObject({
      unknown_tool: false,
      suspect_fabricated_id: false,
      fabricated_arg: null,
    });
  });

  it("ignores project_id smuggled inside an event", async () => {
    const r = await handleIngest(req([toolCall({ project_id: "prj_evil" })]));
    expect(r.body).toMatchObject({ accepted: 0, rejected: [{ index: 0 }] });
  });

  it("503 storage_unavailable when the events insert fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const clickhouse = { insert: vi.fn().mockRejectedValue(new Error("down")) };
    const r = await handleIngest(req([toolCall()]), { clickhouse });
    expect(r).toEqual({ status: 503, body: { error: "storage_unavailable" } });
    vi.restoreAllMocks();
  });

  it("still returns 200 when only the rejections insert fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const clickhouse = {
      insert: vi.fn(async ({ table }: { table: string }) => {
        if (table === "ingest_rejections") throw new Error("down");
      }),
    };
    const r = await handleIngest(req([toolCall(), { type: "tool_call" }]), {
      clickhouse: clickhouse as never,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ accepted: 1, rejected: [{ index: 1 }] });
    vi.restoreAllMocks();
  });

  describe("publishable keys", () => {
    const pubReq = (events: unknown[]) => ({ authorization: `Bearer ${pubKey}`, bodyText: body(events) });
    const REASON = "event type not allowed for publishable key";

    it("accepts widget_view and widget_action", async () => {
      const r = await handleIngest(pubReq([widget("widget_view"), widget("widget_action")]));
      expect(r).toEqual({ status: 200, body: { accepted: 2, rejected: [] } });
    });

    it("rejects tool_call, track, identify, session_start per event", async () => {
      const track = { ...common(), type: "track", name: "n", properties: {} };
      const identify = { ...common(), type: "identify", traits: {} };
      const r = await handleIngest(
        pubReq([toolCall(), widget("widget_view"), track, identify, sessionStart()]),
      );
      expect(r.body).toEqual({
        accepted: 1,
        rejected: [0, 2, 3, 4].map((index) => ({
          index,
          reason: REASON,
        })),
      });
      const rows = await q<{ n: string }>(
        `SELECT sum(count) n FROM ingest_rejections WHERE project_id={p:String} AND reason='${REASON}'`,
      );
      expect(Number(rows[0].n)).toBeGreaterThanOrEqual(4);
    });

    const rowOf = async (eventId: string) =>
      (
        await q<{ u: string | null; t: string; r: string }>(
          `SELECT user_id u, toString(timestamp) t, toString(received_at) r FROM events WHERE project_id={p:String} AND event_id='${eventId}'`,
        )
      )[0];

    it("stores publishable events with user_id null (a widget cannot claim a user)", async () => {
      const e = { ...widget("widget_action"), user_id: "victim" };
      const r = await handleIngest(pubReq([e]));
      expect(r.body).toEqual({ accepted: 1, rejected: [] });
      expect((await rowOf(e.event_id)).u).toBeNull();
    });

    it("clamps publishable timestamps to within 5 minutes of received_at (past and future)", async () => {
      const now = new Date("2026-11-25T12:00:00Z");
      const old = { ...widget("widget_view"), timestamp: "2026-11-22T12:00:00Z" };
      const future = { ...widget("widget_view"), timestamp: "2026-11-25T12:10:00Z" };
      const inWindow = { ...widget("widget_view"), timestamp: "2026-11-25T11:57:00Z" };
      await handleIngest({ ...pubReq([old, future, inWindow]), now });
      expect((await rowOf(old.event_id)).t).toBe("2026-11-25 12:00:00.000");
      expect((await rowOf(future.event_id)).t).toBe("2026-11-25 12:00:00.000");
      expect((await rowOf(inWindow.event_id)).t).toBe("2026-11-25 11:57:00.000");
    });

    it("secret keys keep past timestamps and user_id", async () => {
      const e = toolCall({ timestamp: "2026-11-22T12:00:00Z", user_id: "u_secret" });
      await handleIngest({ ...req([e]), now: new Date("2026-11-25T12:00:00Z") });
      const row = await rowOf(e.event_id);
      expect(row.t).toBe("2026-11-22 12:00:00.000");
      expect(row.u).toBe("u_secret");
    });

    it("secret keys still accept every type", async () => {
      const track = { ...common(), type: "track", name: "n", properties: {} };
      const r = await handleIngest(
        req([toolCall(), sessionStart(), track, widget("widget_view"), widget("widget_action")]),
      );
      expect(r.body).toEqual({ accepted: 5, rejected: [] });
    });
  });

  describe("the public sample project", () => {
    const identify = (o: object = {}) => ({ ...common(), type: "identify", traits: {}, user_id: "u", ...o });
    const trackEvent = (o: object = {}) => ({ ...common(), type: "track", name: "n", properties: {}, ...o });
    const everyType = (is_synthetic: boolean) => [
      { ...sessionStart(), is_synthetic },
      toolCall({ is_synthetic }),
      identify({ is_synthetic }),
      trackEvent({ is_synthetic }),
      { ...widget("widget_view"), is_synthetic },
      { ...widget("widget_action"), is_synthetic },
    ];

    // A stub store: these tests never write to the dev database's sample.
    const ingest = async (projectId: string, events: unknown[], kind: "secret" | "publishable" = "secret") => {
      const insert = vi.fn<(c: { table: string; values: unknown }) => Promise<never>>().mockResolvedValue({} as never);
      const r = await processBody({ projectId, kind, bodyText: body(events) }, { clickhouse: { insert } as never });
      const stored = insert.mock.calls.filter(([c]) => c.table === "events").flatMap(([c]) => c.values as object[]);
      const rejections = insert.mock.calls.filter(([c]) => c.table === "ingest_rejections").flatMap(([c]) => c.values);
      return { r, stored, rejections };
    };

    it("accepts synthetic events of every type", async () => {
      const { r, stored } = await ingest(SAMPLE_PROJECT_ID, everyType(true));
      expect(r).toEqual({ status: 200, body: { accepted: 6, rejected: [] } });
      expect(stored).toHaveLength(6);
    });

    it("rejects non-synthetic events of every type, storing none", async () => {
      const { r, stored, rejections } = await ingest(SAMPLE_PROJECT_ID, everyType(false));
      expect(r).toEqual({
        status: 200,
        body: { accepted: 0, rejected: [0, 1, 2, 3, 4, 5].map((index) => ({ index, reason: SAMPLE_REJECTION })) },
      });
      expect(stored).toEqual([]);
      expect(rejections).toMatchObject([{ project_id: SAMPLE_PROJECT_ID, reason: SAMPLE_REJECTION, count: 6 }]);
    });

    it("rejects per event: the synthetic rest of a mixed batch is stored", async () => {
      const keep = toolCall({ is_synthetic: true });
      const { r, stored } = await ingest(SAMPLE_PROJECT_ID, [toolCall(), keep]);
      expect(r.body).toEqual({ accepted: 1, rejected: [{ index: 0, reason: SAMPLE_REJECTION }] });
      expect(stored).toMatchObject([{ event_id: keep.event_id, is_synthetic: true }]);
    });

    it("applies to publishable keys too", async () => {
      const { r } = await ingest(SAMPLE_PROJECT_ID, [widget("widget_view")], "publishable");
      expect(r.body).toEqual({ accepted: 0, rejected: [{ index: 0, reason: SAMPLE_REJECTION }] });
    });

    it("leaves every other project alone", async () => {
      for (const synthetic of [true, false]) {
        const { r, stored } = await ingest("prj_sample2", everyType(synthetic));
        expect(r).toEqual({ status: 200, body: { accepted: 6, rejected: [] } });
        expect(stored).toHaveLength(6);
      }
    });
  });
});
