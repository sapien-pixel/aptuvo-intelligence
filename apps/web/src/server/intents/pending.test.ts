import { describe, expect, it } from "vitest";
import { newProject, toolCall } from "../analytics/test-fixtures";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { countPending, endedSessionCount, pendingSessions } from "./pending";
import { writeLabels } from "./store";

const at = (hhmm: string) => `2026-11-20T${hhmm}:00Z`;
const ms = (hhmm: string) => Date.parse(at(hhmm));

async function sessionRows(projectId: string) {
  return run<{ session_id: string; first_event_id: string; actor: string; ended_ms: string }>(
    `WITH ${SESSIONS_CTE} SELECT session_id, first_event_id, actor, ended_ms FROM sessions`,
    { projectId },
  );
}

async function labelSession(projectId: string, actor: string, o: { provisional: boolean; lastEventMs: number }) {
  const s = (await sessionRows(projectId)).find((r) => r.actor === actor)!;
  await writeLabels([
    {
      projectId,
      firstEventId: s.first_event_id,
      sessionId: s.session_id,
      intentId: "int_x",
      goal: "g",
      confidence: 0.9,
      provisional: o.provisional,
      lastEventMs: o.lastEventMs,
      classifiedAt: new Date(ms("09:00")),
      model: "m",
    },
  ]);
}

describe("pendingSessions", () => {
  it("lists unlabelled sessions, provisional-now-ended sessions and sessions that grew since labelling", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([
      toolCall({ anonymous_id: "unlabelled", timestamp: at("08:00") }),
      toolCall({ anonymous_id: "provisional", timestamp: at("08:10") }),
      toolCall({ anonymous_id: "grew", timestamp: at("08:20") }),
    ]);
    await labelSession(projectId, "provisional", { provisional: true, lastEventMs: ms("08:10") });
    await labelSession(projectId, "grew", { provisional: false, lastEventMs: ms("08:20") });
    await ingest([toolCall({ anonymous_id: "grew", timestamp: at("08:25") })]);

    const now = new Date(ms("12:00"));
    const pending = await pendingSessions(projectId, 10, now);
    const actors = new Map((await sessionRows(projectId)).map((r) => [r.session_id, r.actor]));
    expect(pending.map((p) => actors.get(p.sessionId))).toEqual(["unlabelled", "provisional", "grew"]);
    expect(pending.find((p) => actors.get(p.sessionId) === "grew")?.endedMs).toBe(ms("08:25"));
    expect(await countPending(projectId, now)).toBe(3);
    expect((await pendingSessions(projectId, 2, now)).length).toBe(2);
  });

  it("lists the most recently ended sessions first with order 'newest'", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([
      toolCall({ anonymous_id: "early", timestamp: at("08:00") }),
      toolCall({ anonymous_id: "late", timestamp: at("10:00") }),
      toolCall({ anonymous_id: "middle", timestamp: at("09:00") }),
    ]);
    const now = new Date(ms("12:00"));
    const actors = new Map((await sessionRows(projectId)).map((r) => [r.session_id, r.actor]));
    const names = (rows: { sessionId: string }[]) => rows.map((p) => actors.get(p.sessionId));
    expect(names(await pendingSessions(projectId, 10, now))).toEqual(["early", "middle", "late"]);
    expect(names(await pendingSessions(projectId, 2, now, [], "newest"))).toEqual(["late", "middle"]);
  });

  it("counts only pending sessions that started before startedBeforeMs when given", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([
      toolCall({ anonymous_id: "yesterday", timestamp: "2026-11-19T23:00:00Z" }),
      toolCall({ anonymous_id: "today", timestamp: at("08:00") }),
    ]);
    const now = new Date(ms("12:00"));
    expect(await countPending(projectId, now)).toBe(2);
    expect(await countPending(projectId, now, { startedBeforeMs: Date.parse("2026-11-20T00:00:00Z") })).toBe(1);
  });

  it("gives unlabelled sessions '' / 0 label columns even with join_use_nulls = 1", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([toolCall({ anonymous_id: "u", timestamp: at("08:00") })]);
    const [row] = await run<{ intent_id: string | null; goal: string | null; provisional: number | null; labelled_last_event_ms: string | null }>(
      `WITH ${SESSIONS_CTE} SELECT intent_id, goal, provisional, labelled_last_event_ms FROM sessions SETTINGS join_use_nulls = 1`,
      { projectId },
    );
    expect({ ...row, labelled_last_event_ms: Number(row!.labelled_last_event_ms) }).toEqual({
      intent_id: "",
      goal: "",
      provisional: 0,
      labelled_last_event_ms: 0,
    });
  });

  it("does not list a final label whose session has not grown", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([toolCall({ anonymous_id: "done", timestamp: at("08:00") })]);
    await labelSession(projectId, "done", { provisional: false, lastEventMs: ms("08:00") });
    const now = new Date(ms("12:00"));
    expect(await pendingSessions(projectId, 10, now)).toEqual([]);
    expect(await countPending(projectId, now)).toBe(0);
  });

  it("marks sessions active when ended within 30 minutes", async () => {
    const { projectId, ingest } = await newProject();
    await ingest([
      toolCall({ anonymous_id: "old", timestamp: at("08:00") }),
      toolCall({ anonymous_id: "edge", timestamp: at("11:30") }),
      toolCall({ anonymous_id: "live", timestamp: at("11:45") }),
      toolCall({ anonymous_id: "live-provisional", timestamp: at("11:50") }),
    ]);
    await labelSession(projectId, "live-provisional", { provisional: true, lastEventMs: ms("11:50") });
    const now = new Date(ms("12:00"));
    const pending = await pendingSessions(projectId, 10, now);
    // ended exactly 30 minutes ago is still active; a provisional label on a still-active session
    // that has not grown is not pending
    expect(pending.map((p) => p.active)).toEqual([false, true, true]);
    expect(await endedSessionCount(projectId, now)).toBe(1);
  });
});
