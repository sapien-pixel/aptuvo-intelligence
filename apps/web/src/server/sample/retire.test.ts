import { describe, expect, it } from "vitest";
import { getClickHouse } from "../clickhouse";
import { chTime } from "../ingest/to-row";
import { checkRetireCutoff, countEventsBefore, deleteEventsBefore, retireTargetCheck } from "./retire";

const NOW = new Date("2026-11-27T12:00:00Z");

describe("checkRetireCutoff", () => {
  it("accepts an ISO time in the last 30 days", () => {
    const r = checkRetireCutoff("2026-11-20T08:30:00Z", NOW);
    expect(r).toEqual({ ok: true, before: new Date("2026-11-20T08:30:00Z") });
    expect(checkRetireCutoff(NOW.toISOString(), NOW).ok).toBe(true);
    expect(checkRetireCutoff("2026-10-28T12:00:00Z", NOW).ok).toBe(true);
  });

  it("refuses a missing or unparseable value, the future, and more than 30 days ago", () => {
    for (const bad of [undefined, "", "yesterday", "2026-13-01T00:00:00Z"]) {
      const r = checkRetireCutoff(bad, NOW);
      expect(r.ok).toBe(false);
    }
    const future = checkRetireCutoff("2026-11-27T12:00:01Z", NOW);
    expect(future).toMatchObject({ ok: false });
    expect(!future.ok && future.message).toMatch(/future/);
    const old = checkRetireCutoff("2026-10-28T11:59:59Z", NOW);
    expect(old).toMatchObject({ ok: false });
    expect(!old.ok && old.message).toMatch(/30 days/);
  });
});

const REMOTE = {
  DATABASE_URL: "postgres://u:p@ep-cool-1234-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
  CLICKHOUSE_URL: "https://abc123.us-east-1.aws.clickhouse.cloud:8443",
  CLICKHOUSE_USER: "default",
  CLICKHOUSE_PASSWORD: "secret",
  CLICKHOUSE_DB: "tributary",
};

describe("retireTargetCheck", () => {
  it("a remote target with every variable set may be counted without --yes, but not deleted from", () => {
    const r = retireTargetCheck(REMOTE, ["--before", "x"]);
    expect(r.clickhouseHost).toBe("abc123.us-east-1.aws.clickhouse.cloud");
    expect(r.count.ok).toBe(true);
    expect(r.remove.ok).toBe(false);
    const yes = retireTargetCheck(REMOTE, ["--before", "x", "--yes"]);
    expect(yes.count.ok).toBe(true);
    expect(yes.remove.ok).toBe(true);
  });

  it("a remote target with a variable left to its local default may not even be counted", () => {
    const partial = { ...REMOTE, CLICKHOUSE_PASSWORD: undefined };
    const r = retireTargetCheck(partial, ["--yes"]);
    expect(r.count.ok).toBe(false);
    expect(r.remove.ok).toBe(false);
    expect(!r.count.ok && r.count.message).toMatch(/CLICKHOUSE_PASSWORD/);
  });

  it("local targets: counting is always allowed, deleting needs --yes", () => {
    expect(retireTargetCheck({}, []).count.ok).toBe(true);
    expect(retireTargetCheck({}, []).remove.ok).toBe(false);
    expect(retireTargetCheck({}, ["--yes"]).remove.ok).toBe(true);
  });
});

describe("countEventsBefore / deleteEventsBefore", () => {
  it("counts and deletes only the project's rows received before the cutoff", async () => {
    const projectId = `prj_test_${crypto.randomUUID()}`;
    const other = `prj_test_${crypto.randomUUID()}`;
    const row = (project: string, receivedAt: string) => ({
      project_id: project,
      schema_version: 1,
      received_at: chTime(new Date(receivedAt)),
      event_id: crypto.randomUUID(),
      // Backfilled events are old by timestamp but recent by received_at; only received_at counts.
      timestamp: chTime(new Date("2026-09-01T00:00:00Z")),
      type: "tool_call",
      transport_session_id: null,
      user_id: null,
      anonymous_id: "anon",
      client: "claude",
      client_name: "c",
      client_version: "1",
      sdk_version: "0",
      is_synthetic: true,
      tool_name: "search",
      args: "{}",
      intent_hint: null,
      duration_ms: 1,
      is_error: false,
      error_message: null,
      result_size: 1,
    });
    await getClickHouse().insert({
      table: "events",
      format: "JSONEachRow",
      values: [
        row(projectId, "2026-11-01T00:00:00Z"),
        row(projectId, "2026-11-20T08:29:59.999Z"),
        row(projectId, "2026-11-20T08:30:00Z"),
        row(projectId, "2026-11-26T00:00:00Z"),
        row(other, "2026-11-01T00:00:00Z"),
      ],
    });
    const cutoff = new Date("2026-11-20T08:30:00Z");
    expect(await countEventsBefore(projectId, cutoff)).toBe(2);
    await deleteEventsBefore(projectId, cutoff);
    expect(await countEventsBefore(projectId, cutoff)).toBe(0);
    expect(await countEventsBefore(projectId, new Date("2026-12-01T00:00:00Z"))).toBe(2);
    expect(await countEventsBefore(other, cutoff)).toBe(1);
  });
});
