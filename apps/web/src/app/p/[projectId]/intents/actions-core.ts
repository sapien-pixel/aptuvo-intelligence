import { z } from "zod";
import { mergeIntent, updateIntentText } from "../../../../server/intents/merge";
import { hasWriteAccess } from "../../../../server/projects";

type Deps = Parameters<typeof hasWriteAccess>[1];

export type IntentActionResult =
  | { ok: true }
  | { ok: false; error: "read-only" | "not-found" }
  | { ok: false; error: "invalid"; message: string };

const TextSchema = z.object({
  label: z.string().trim().min(1, "Name is required").max(60, "Name is at most 60 characters"),
  description: z.string().trim().max(160, "Description is at most 160 characters").optional(),
});

export async function renameIntentCore(
  deps: Deps,
  projectId: string,
  id: string,
  label: string,
  description?: string,
): Promise<IntentActionResult> {
  if (!(await hasWriteAccess(projectId, deps))) return { ok: false, error: "read-only" };
  const parsed = TextSchema.safeParse({ label, description });
  if (!parsed.success) return { ok: false, error: "invalid", message: parsed.error.issues[0]?.message ?? "Invalid" };
  const found = await updateIntentText(projectId, id, parsed.data.label, parsed.data.description);
  return found ? { ok: true } : { ok: false, error: "not-found" };
}

export async function mergeIntentCore(
  deps: Deps,
  projectId: string,
  sourceId: string,
  targetId: string,
): Promise<IntentActionResult> {
  if (!(await hasWriteAccess(projectId, deps))) return { ok: false, error: "read-only" };
  const outcome = await mergeIntent(projectId, sourceId, targetId);
  if (outcome === "ok") return { ok: true };
  if (outcome === "not-found") return { ok: false, error: "not-found" };
  return { ok: false, error: "invalid", message: "Pick another active intent to merge into." };
}
