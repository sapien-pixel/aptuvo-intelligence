"use server";

import { revalidatePath } from "next/cache";
import { hasWriteAccess } from "../../../../server/projects";
import {
  createFunnelCore,
  deleteFunnelCore,
  type FunnelActionResult,
  setDefaultFunnelCore,
  updateFunnelCore,
} from "./actions-core";

type Core = typeof createFunnelCore;

async function withAccess(core: Core, projectId: string, input: unknown): Promise<FunnelActionResult> {
  // Session first, then project access, then canWrite; the core refuses when canWrite is false.
  const canWrite = await hasWriteAccess(projectId);
  const result = await core({ canWrite, projectId, input });
  if (result.ok) revalidatePath(`/p/${projectId}/funnels`, "layout");
  return result;
}

export async function createFunnelAction(projectId: string, def: unknown): Promise<FunnelActionResult> {
  return withAccess(createFunnelCore, projectId, def);
}

export async function updateFunnelAction(projectId: string, id: string, def: unknown): Promise<FunnelActionResult> {
  return withAccess(updateFunnelCore, projectId, { id, def });
}

export async function deleteFunnelAction(projectId: string, id: string): Promise<FunnelActionResult> {
  return withAccess(deleteFunnelCore, projectId, { id });
}

export async function setDefaultFunnelAction(projectId: string, id: string): Promise<FunnelActionResult> {
  return withAccess(setDefaultFunnelCore, projectId, { id });
}
