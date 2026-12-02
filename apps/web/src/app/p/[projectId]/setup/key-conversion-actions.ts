"use server";

import { revalidatePath } from "next/cache";
import { type KeyConversionResult, setKeyConversionCore } from "./key-conversion-actions-core";

export async function setKeyConversionAction(projectId: string, name: string | null): Promise<KeyConversionResult> {
  const result = await setKeyConversionCore(undefined, projectId, name === "" ? null : name);
  if (result.ok) revalidatePath(`/p/${projectId}/setup`);
  return result;
}
