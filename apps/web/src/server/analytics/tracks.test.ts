import { beforeEach, describe, expect, it } from "vitest";
import { run, SESSIONS_CTE } from "../sessions/queries";
import { TRACKS_CTE } from "./tracks";
import { newProject, toolCall, track } from "./test-fixtures";

let projectId: string;
let ingest: Awaited<ReturnType<typeof newProject>>["ingest"];

beforeEach(async () => {
  ({ projectId, ingest } = await newProject("tracks-test"));
});

type Placed = {
  event_id: string;
  name: string;
  user_id: string | null;
  session_id: string | null;
  attributed_session_id: string | null;
};

async function placed(): Promise<Record<string, Placed>> {
  const rows = await run<Placed>(
    `WITH ${SESSIONS_CTE}, ${TRACKS_CTE}
     SELECT event_id, name, user_id, session_id, attributed_session_id FROM placed_tracks`,
    { projectId },
  );
  return Object.fromEntries(rows.map((r) => [r.name, r]));
}

async function sessionIds(): Promise<{ session_id: string; started_ms: string }[]> {
  return run(`WITH ${SESSIONS_CTE} SELECT session_id, started_ms FROM sessions ORDER BY started_ms`, {
    projectId,
  });
}

const u1 = { user_id: "u1", anonymous_id: "a1" };

describe("placed_tracks", () => {
  it("places a track inside the session span + 30 min; later ones are unplaced", async () => {
    await ingest([
      toolCall({ ...u1, timestamp: "2026-11-20T10:00:00Z" }),
      toolCall({ ...u1, timestamp: "2026-11-20T10:10:00Z" }),
      track({ ...u1, name: "inside", timestamp: "2026-11-20T10:05:00Z" }),
      track({ ...u1, name: "edge", timestamp: "2026-11-20T10:40:00Z" }), // ended + 30 min exactly
      track({ ...u1, name: "after", timestamp: "2026-11-20T10:40:01Z" }),
    ]);
    const [s] = await sessionIds();
    const p = await placed();
    expect(p.inside.session_id).toBe(s.session_id);
    expect(p.edge.session_id).toBe(s.session_id);
    expect(p.after.session_id).toBeNull();
  });

  it("attributes an unplaced track to the latest session within 7 days, else null", async () => {
    await ingest([
      toolCall({ ...u1, timestamp: "2026-11-01T10:00:00Z" }),
      toolCall({ ...u1, timestamp: "2026-11-10T10:00:00Z" }),
      toolCall({ ...u1, timestamp: "2026-11-12T10:00:00Z" }),
      track({ ...u1, name: "inside", timestamp: "2026-11-12T10:01:00Z" }),
      track({ ...u1, name: "day_later", timestamp: "2026-11-13T10:00:00Z" }),
      track({ ...u1, name: "six_days", timestamp: "2026-11-19T09:00:00Z" }),
      track({ ...u1, name: "too_late", timestamp: "2026-11-19T10:00:01Z" }),
      track({ ...u1, name: "before_any", timestamp: "2026-10-30T00:00:00Z" }),
    ]);
    const [, , latest] = await sessionIds();
    const p = await placed();
    // A placed track is credited to the session it happened in.
    expect(p.inside).toMatchObject({ session_id: latest.session_id, attributed_session_id: latest.session_id });
    expect(p.day_later).toMatchObject({ session_id: null, attributed_session_id: latest.session_id });
    expect(p.six_days).toMatchObject({ session_id: null, attributed_session_id: latest.session_id });
    expect(p.too_late).toMatchObject({ session_id: null, attributed_session_id: null });
    expect(p.before_any).toMatchObject({ session_id: null, attributed_session_id: null });
  });

  it("a track without user_id is never placed", async () => {
    await ingest([
      toolCall({ anonymous_id: "a2", timestamp: "2026-11-20T10:00:00Z" }),
      track({ anonymous_id: "a2", name: "anon", timestamp: "2026-11-20T10:01:00Z" }),
    ]);
    const p = await placed();
    expect(p.anon).toMatchObject({ user_id: null, session_id: null, attributed_session_id: null });
  });

  it("dedupes retried track events by event_id", async () => {
    const t = track({ ...u1, name: "once", timestamp: "2026-11-20T10:01:00Z" });
    await ingest([toolCall({ ...u1, timestamp: "2026-11-20T10:00:00Z" }), t]);
    await ingest([t]);
    const rows = await run<{ n: string }>(
      `WITH ${SESSIONS_CTE}, ${TRACKS_CTE} SELECT count() AS n FROM placed_tracks`,
      { projectId },
    );
    expect(Number(rows[0].n)).toBe(1);
  });
});
