import { hasWriteAccess } from "../../../../server/projects";
import { createProjectKey, revokeKey, type KeyKind } from "../../../../server/keys";

type Deps = Parameters<typeof hasWriteAccess>[1];

async function requireWrite(projectId: string, deps?: Deps) {
  if (!(await hasWriteAccess(projectId, deps))) throw new Error("read-only project");
}

export async function createKey(
  projectId: string,
  kind: KeyKind,
  deps?: Deps,
): Promise<{ key: string }> {
  await requireWrite(projectId, deps);
  return { key: await createProjectKey(projectId, kind === "publishable" ? "publishable" : "secret") };
}

export async function revokeKeyById(projectId: string, keyId: string, deps?: Deps): Promise<void> {
  await requireWrite(projectId, deps);
  await revokeKey(projectId, keyId);
}
