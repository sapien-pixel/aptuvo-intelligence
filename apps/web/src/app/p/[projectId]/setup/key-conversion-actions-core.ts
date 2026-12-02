import { setKeyConversion, trackEventNames } from "../../../../server/key-conversion";
import { hasWriteAccess } from "../../../../server/projects";

type Deps = Parameters<typeof hasWriteAccess>[1];

export type KeyConversionResult = { ok: true } | { ok: false; error: "read-only" | "invalid" };

/** `name` must be a track event the project sent recently, or null to clear. */
export async function setKeyConversionCore(
  deps: Deps,
  projectId: string,
  name: string | null,
): Promise<KeyConversionResult> {
  if (!(await hasWriteAccess(projectId, deps))) return { ok: false, error: "read-only" };
  if (name !== null && !(await trackEventNames(projectId)).includes(name)) {
    return { ok: false, error: "invalid" };
  }
  await setKeyConversion(projectId, name);
  return { ok: true };
}
