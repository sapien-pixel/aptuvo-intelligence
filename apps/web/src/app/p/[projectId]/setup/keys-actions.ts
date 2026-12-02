"use server";

import { revalidatePath } from "next/cache";
import type { KeyKind } from "../../../../server/keys";
import { createKey, revokeKeyById } from "./keys-actions-core";

export async function createKeyAction(
  projectId: string,
  kind: KeyKind,
): Promise<{ key: string }> {
  const result = await createKey(projectId, kind);
  revalidatePath(`/p/${projectId}/setup`);
  return result;
}

export async function revokeKeyAction(projectId: string, keyId: string): Promise<void> {
  await revokeKeyById(projectId, keyId);
  revalidatePath(`/p/${projectId}/setup`);
}
