"use server";

import { redirect } from "next/navigation";
import { getSession, signOut } from "@/server/auth";
import { createProject } from "@/server/projects";

export type CreateProjectState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "created"; projectId: string; name: string; key: string };

export async function createProjectAction(
  _prev: CreateProjectState,
  formData: FormData,
): Promise<CreateProjectState> {
  const name = String(formData.get("name") ?? "");
  try {
    const { projectId, key } = await createProject(name);
    return { status: "created", projectId, name: name.trim(), key };
  } catch (err) {
    return { status: "error", message: err instanceof Error ? err.message : "Could not create project" };
  }
}

export async function signOutAction(): Promise<void> {
  // Signed-out visitors to the public sample see the project shell; with no session there is
  // nothing to end, so go straight to sign-in instead of asking the auth server to sign out.
  if (await getSession()) await signOut();
  redirect("/sign-in");
}
