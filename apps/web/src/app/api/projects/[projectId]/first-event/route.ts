import { firstEventAt } from "@/server/first-event";
import { requireProjectAccess } from "@/server/projects";

const isNotFound = (e: unknown) =>
  typeof e === "object" && e !== null && (e as { digest?: unknown }).digest === "NEXT_HTTP_ERROR_FALLBACK;404";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  try {
    const { signedIn } = await requireProjectAccess(projectId);
    // The sample's pages are readable signed out; this endpoint needs a session for every project.
    if (!signedIn) return new Response(null, { status: 404 });
  } catch (e) {
    // Route handlers don't render not-found pages; answer with a bare 404.
    if (isNotFound(e)) return new Response(null, { status: 404 });
    throw e;
  }
  return Response.json(
    { receivedAt: await firstEventAt(projectId) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
