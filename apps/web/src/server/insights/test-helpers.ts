import { newProject, toolCall, track, type Ev } from "../analytics/test-fixtures";
import { createIntents, writeLabels } from "../intents/store";
import { run, SESSIONS_CTE } from "../sessions/queries";

/** Test-only: a fresh project with helpers to add one-actor sessions and label them. */
export async function insightsProject(name = "insights-test") {
  const p = await newProject(name);

  /** One session for `actor`: a tool call per entry of `tools`, a minute apart from `start`. */
  const session = (actor: string, start: string, tools: (string | Ev)[], o: Ev = {}): Ev[] =>
    tools.map((t, i) =>
      toolCall({
        anonymous_id: actor,
        timestamp: new Date(Date.parse(start) + i * 60_000).toISOString(),
        ...o,
        ...(typeof t === "string" ? { tool_name: t } : t),
      }),
    );

  /** A key-conversion track placed in the actor's session started at `start`. */
  const converts = (actor: string, start: string, o: Ev = {}): Ev =>
    track({ anonymous_id: actor, timestamp: new Date(Date.parse(start) + 5 * 60_000).toISOString(), ...o });

  /** Labels every session whose actor matches `pick` with a new intent called `label`; returns its id. */
  async function label(labelText: string, pick: (actor: string) => boolean): Promise<string> {
    const [intent] = await createIntents(p.projectId, [{ label: labelText, description: `${labelText} d` }], "claude");
    const rows = await run<{ session_id: string; first_event_id: string; actor: string; ended_ms: string }>(
      `WITH ${SESSIONS_CTE} SELECT session_id, first_event_id, actor, ended_ms FROM sessions`,
      { projectId: p.projectId },
    );
    await writeLabels(
      rows
        .filter((r) => pick(r.actor))
        .map((r) => ({
          projectId: p.projectId,
          firstEventId: r.first_event_id,
          sessionId: r.session_id,
          intentId: intent!.id,
          goal: "g",
          confidence: 0.9,
          provisional: false,
          lastEventMs: Number(r.ended_ms),
          classifiedAt: new Date(),
          model: "m",
        })),
    );
    return intent!.id;
  }

  return { ...p, session, converts, label };
}
