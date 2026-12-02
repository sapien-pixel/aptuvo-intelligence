import { and, asc, eq, or } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "./db/client";
import { member, projects } from "./db/schema";
import { getSession, type AppSession } from "./auth";
import { createProjectKey } from "./keys";
import { SAMPLE_PROJECT_ID } from "./sample/public";

export type ProjectSummary = { id: string; name: string; isSample: boolean };

type Deps = { getSession: () => Promise<AppSession | null> };
const defaultDeps: Deps = { getSession };

export const PROJECT_NAME_MAX = 80;

export type ProjectAccess = { project: ProjectSummary; canWrite: boolean; signedIn: boolean };

/**
 * The only gate for pages and actions under /p/[projectId]. Signed out, only `prj_sample` is
 * readable, and only while its row is flagged `is_sample`. Every other signed-out request,
 * missing projects and non-members all get the same 404.
 */
export async function requireProjectAccess(projectId: string, deps: Deps = defaultDeps): Promise<ProjectAccess> {
  const session = await deps.getSession();
  if (!session && projectId !== SAMPLE_PROJECT_ID) notFound();

  const [project] = await getDb()
    .select({
      id: projects.id,
      name: projects.name,
      isSample: projects.isSample,
      organizationId: projects.organizationId,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) notFound();

  const summary = { id: project.id, name: project.name, isSample: project.isSample };
  if (!session) {
    if (!project.isSample) notFound();
    return { project: summary, canWrite: false, signedIn: false };
  }
  // The sample project is readable by every signed-in user, never writable.
  if (project.isSample) return { project: summary, canWrite: false, signedIn: true };

  if (!project.organizationId) notFound();
  const [row] = await getDb()
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, project.organizationId), eq(member.userId, session.user.id)))
    .limit(1);
  if (!row) notFound();
  return { project: summary, canWrite: true, signedIn: true };
}

/**
 * The gate for write server actions: a missing session is rejected before anything else, then
 * project access (which 404s non-members), then `canWrite`.
 */
export async function hasWriteAccess(projectId: string, deps: Deps = defaultDeps): Promise<boolean> {
  if (!(await deps.getSession())) return false;
  return (await requireProjectAccess(projectId, deps)).canWrite;
}

/** The user's organizations' projects, newest last, then the sample project. */
export async function listProjectsForUser(userId: string): Promise<ProjectSummary[]> {
  const rows = await getDb()
    .selectDistinct({
      id: projects.id,
      name: projects.name,
      isSample: projects.isSample,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .leftJoin(
      member,
      and(eq(member.organizationId, projects.organizationId), eq(member.userId, userId)),
    )
    .where(or(eq(projects.isSample, true), eq(member.userId, userId)))
    .orderBy(asc(projects.isSample), asc(projects.createdAt));
  return rows.map(({ id, name, isSample }) => ({ id, name, isSample }));
}

/** Creates a project in the active organization with its first API key. */
export async function createProject(
  name: string,
  deps: Deps = defaultDeps,
): Promise<{ projectId: string; key: string }> {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > PROJECT_NAME_MAX) {
    throw new Error(`Project name must be 1-${PROJECT_NAME_MAX} characters`);
  }
  const session = await deps.getSession();
  if (!session) throw new Error("Sign in to create a project");
  const orgId = session.activeOrganizationId;
  if (!orgId) throw new Error("You need an organization to create a project");

  const [row] = await getDb()
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, session.user.id)))
    .limit(1);
  if (!row) throw new Error("You are not a member of the active organization");

  const [project] = await getDb()
    .insert(projects)
    .values({ name: trimmed, organizationId: orgId })
    .returning({ id: projects.id });
  const key = await createProjectKey(project.id);
  return { projectId: project.id, key };
}
