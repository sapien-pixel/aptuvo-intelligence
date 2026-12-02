"use server";

import { revalidatePath } from "next/cache";
import { getClaude } from "../../../../server/ai/claude";
import { getSession } from "../../../../server/auth";
import { type RefreshResult, refreshBriefingForViewer } from "./actions-core";

export async function refreshBriefingAction(projectId: string): Promise<RefreshResult> {
  const result = await refreshBriefingForViewer({ getSession, getClaude: () => getClaude() }, projectId);
  if (result.ok) revalidatePath(`/p/${projectId}`);
  return result;
}
