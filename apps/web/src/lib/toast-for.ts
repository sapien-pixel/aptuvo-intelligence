export type ActionOutcome = { ok: true; message?: string } | { ok: false; error: string };

/** What to tell the user after a server action: the given success text, or the action's own error. */
export function toastFor(result: ActionOutcome, success: string): { kind: "success" | "error"; text: string } {
  return result.ok ? { kind: "success", text: success } : { kind: "error", text: result.error };
}
