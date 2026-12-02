"use server";

import { revalidatePath } from "next/cache";
import { type IntentActionResult, mergeIntentCore, renameIntentCore } from "./actions-core";

export async function renameIntentAction(
  projectId: string,
  id: string,
  label: string,
  description?: string,
): Promise<IntentActionResult> {
  const result = await renameIntentCore(undefined, projectId, id, label, description);
  if (result.ok) revalidatePath(`/p/${projectId}/intents`);
  return result;
}

export async function mergeIntentAction(projectId: string, sourceId: string, targetId: string): Promise<IntentActionResult> {
  const result = await mergeIntentCore(undefined, projectId, sourceId, targetId);
  if (result.ok) revalidatePath(`/p/${projectId}/intents`);
  return result;
}
