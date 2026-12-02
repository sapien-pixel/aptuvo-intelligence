import { z } from "zod";
import { FunnelDefSchema } from "../../../../server/analytics/funnels";
import { createFunnel, deleteFunnel, setDefaultFunnel, updateFunnel } from "../../../../server/funnels-store";

export type FunnelActionResult =
  | { ok: true; id: string }
  | { ok: false; error: "read-only" | "not-found" }
  | { ok: false; error: "invalid"; message: string };

type Args = { canWrite: boolean; projectId: string; input: unknown };

const IdSchema = z.string().min(1).max(64);
const UpdateSchema = z.object({ id: IdSchema, def: z.unknown() });
const DeleteSchema = z.object({ id: IdSchema });

function invalid(e: z.ZodError): FunnelActionResult {
  const issue = e.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  return { ok: false, error: "invalid", message: `${where}${issue?.message ?? "Invalid funnel"}` };
}

/** Pure action logic: callers pass `canWrite` from requireProjectAccess. Input is untrusted. */
export async function createFunnelCore({ canWrite, projectId, input }: Args): Promise<FunnelActionResult> {
  if (!canWrite) return { ok: false, error: "read-only" };
  const def = FunnelDefSchema.safeParse(input);
  if (!def.success) return invalid(def.error);
  const f = await createFunnel(projectId, def.data);
  return { ok: true, id: f.id };
}

export async function updateFunnelCore({ canWrite, projectId, input }: Args): Promise<FunnelActionResult> {
  if (!canWrite) return { ok: false, error: "read-only" };
  const req = UpdateSchema.safeParse(input);
  if (!req.success) return invalid(req.error);
  const def = FunnelDefSchema.safeParse(req.data.def);
  if (!def.success) return invalid(def.error);
  const f = await updateFunnel(projectId, req.data.id, def.data);
  return f ? { ok: true, id: f.id } : { ok: false, error: "not-found" };
}

export async function deleteFunnelCore({ canWrite, projectId, input }: Args): Promise<FunnelActionResult> {
  if (!canWrite) return { ok: false, error: "read-only" };
  const req = DeleteSchema.safeParse(input);
  if (!req.success) return invalid(req.error);
  return (await deleteFunnel(projectId, req.data.id))
    ? { ok: true, id: req.data.id }
    : { ok: false, error: "not-found" };
}

export async function setDefaultFunnelCore({ canWrite, projectId, input }: Args): Promise<FunnelActionResult> {
  if (!canWrite) return { ok: false, error: "read-only" };
  const req = DeleteSchema.safeParse(input);
  if (!req.success) return invalid(req.error);
  return (await setDefaultFunnel(projectId, req.data.id))
    ? { ok: true, id: req.data.id }
    : { ok: false, error: "not-found" };
}
