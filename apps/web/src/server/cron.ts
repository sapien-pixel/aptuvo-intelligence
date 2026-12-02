import { createHash, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ClaudeLike } from "./ai/claude";
import { getDb } from "./db/client";
import { projects } from "./db/schema";
import { WORKER_BATCHES, WORK_TIME_BUDGET_MS } from "./intents/constants";
import { labelProject, type LabelResult } from "./intents/label";
import { countPending } from "./intents/pending";
import { refreshInsights } from "./insights/store";
import { run } from "./sessions/queries";

const RECENT_DAYS = 14;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** True when the request carries `Authorization: Bearer <secret>`; false for an unset secret. */
export function isCronAuthorized(req: Request, secret: string | undefined): boolean {
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer (.+)$/.exec(header);
  if (!m) return false;
  // Hashing first makes the compare constant-time regardless of length.
  return timingSafeEqual(digest(m[1]!), digest(secret));
}

export type NeedingWorkDeps = {
  now?: Date;
  /** Candidate project ids; defaults to every Postgres project. */
  listProjectIds?: () => Promise<string[]>;
  countPending?: (projectId: string, now: Date) => Promise<number>;
};

const PENDING_CHECK_CONCURRENCY = 4;

/**
 * Projects with sessions in the last 14 days, plus the quieter ones that still have pending
 * sessions (exact `countPending`, checked a few at a time).
 */
export async function projectsNeedingWork(deps: NeedingWorkDeps = {}): Promise<string[]> {
  const now = deps.now ?? new Date();
  const count = deps.countPending ?? countPending;
  const candidates = await (deps.listProjectIds ?? defaultProjectIds)();
  const rows = await run<{ project_id: string }>(
    `SELECT DISTINCT project_id FROM events
     WHERE type != 'track' AND timestamp >= fromUnixTimestamp64Milli({sinceMs:Int64}, 'UTC')`,
    { sinceMs: now.getTime() - RECENT_DAYS * 86_400_000 },
  );
  const recent = new Set(rows.map((r) => r.project_id));
  const needing = candidates.filter((id) => recent.has(id));
  const quiet = candidates.filter((id) => !recent.has(id));
  for (let i = 0; i < quiet.length; i += PENDING_CHECK_CONCURRENCY) {
    const chunk = quiet.slice(i, i + PENDING_CHECK_CONCURRENCY);
    const counts = await Promise.all(chunk.map((id) => count(id, now)));
    chunk.forEach((id, j) => {
      if (counts[j]! > 0) needing.push(id);
    });
  }
  return needing;
}

async function defaultProjectIds(): Promise<string[]> {
  return (await getDb().select({ id: projects.id }).from(projects)).map((p) => p.id);
}

export type DailyDeps = {
  secret: string | undefined;
  baseUrl: string;
  fetch: typeof fetch;
  projects: () => Promise<string[]>;
};

/** Workers answer 202 before doing the work, so this only bounds a stuck request. */
const WORKER_REQUEST_TIMEOUT_MS = 10_000;

/** The daily dispatcher: one worker request per project, in parallel, failures counted not thrown. */
export async function handleDaily(req: Request, deps: DailyDeps): Promise<Response> {
  if (!isCronAuthorized(req, deps.secret)) return new Response("Unauthorized", { status: 401 });
  const ids = await deps.projects();
  const base = deps.baseUrl.replace(/\/+$/, "");
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const url = `${base}/api/cron/project?projectId=${encodeURIComponent(id)}`;
      const res = await deps.fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${deps.secret}` },
        signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`worker ${id} answered ${res.status}`);
    }),
  );
  const failed = results.filter((r) => r.status === "rejected").length;
  return Response.json({ projects: ids.length, ok: ids.length - failed, failed });
}

/** The worker function's limit (its route's maxDuration), counted from the start of the run. */
export const WORKER_BUDGET_MS = 60_000;
/** Below this much time left after labelling, the Briefing is written from templates. */
export const INSIGHTS_MIN_REMAINING_MS = 15_000;

type InsightsStatus = "written" | "fresh" | "cooldown" | "error";

export type RunWorkerDeps = {
  claude: ClaudeLike | null;
  label?: typeof labelProject;
  /**
   * Writes today's Briefing (`claude: null` = templates); `rewrite` replaces an existing row.
   * Defaults to `refreshInsights`.
   */
  refreshInsights?: (projectId: string, o: { claude: ClaudeLike | null; rewrite: boolean }) => Promise<"written" | "fresh" | "cooldown">;
  /** Milliseconds; defaults to Date.now. */
  clock?: () => number;
};

export type WorkerResult = (LabelResult | { skipped: "labelling disabled" }) & { insights: InsightsStatus };

/**
 * One project's daily work: labels up to WORKER_BATCHES batches, then writes today's Briefing,
 * rewriting it when this run labelled sessions (an earlier row may have counted them as missing).
 * Claude writes it only while INSIGHTS_MIN_REMAINING_MS of the budget remain. An insights failure
 * is reported, not thrown.
 */
export async function runWorker(projectId: string, deps: RunWorkerDeps): Promise<WorkerResult> {
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const write =
    deps.refreshInsights ?? ((id, o) => refreshInsights({ claude: o.claude }, id, { rewrite: o.rewrite }));
  const insights = async (o: { claude: ClaudeLike | null; rewrite: boolean }): Promise<InsightsStatus> => {
    try {
      return await write(projectId, o);
    } catch (e) {
      console.error(`insights for ${projectId} failed`, e);
      return "error";
    }
  };
  if (!deps.claude) return { skipped: "labelling disabled", insights: await insights({ claude: null, rewrite: false }) };
  const result = await (deps.label ?? labelProject)({ claude: deps.claude }, projectId, {
    maxBatches: WORKER_BATCHES,
    timeBudgetMs: WORK_TIME_BUDGET_MS,
  });
  const remaining = WORKER_BUDGET_MS - (clock() - started);
  const claude = remaining >= INSIGHTS_MIN_REMAINING_MS ? deps.claude : null;
  return { ...result, insights: await insights({ claude, rewrite: result.labelled > 0 }) };
}

export type WorkerDeps = RunWorkerDeps & {
  secret: string | undefined;
  projectExists?: (id: string) => Promise<boolean>;
  /** Runs the work after the response is sent: Next's `after` in the route. */
  background: (task: () => Promise<void>) => void;
};

async function defaultProjectExists(id: string): Promise<boolean> {
  const [row] = await getDb().select({ id: projects.id }).from(projects).where(eq(projects.id, id));
  return Boolean(row);
}

/**
 * The per-project worker route: checks the secret and the project, answers 202 straight away and
 * runs `runWorker` in the background, so the dispatcher never waits on labelling.
 */
export async function handleWorker(req: Request, deps: WorkerDeps): Promise<Response> {
  if (!isCronAuthorized(req, deps.secret)) return new Response("Unauthorized", { status: 401 });
  const projectId = new URL(req.url).searchParams.get("projectId");
  if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
  if (!(await (deps.projectExists ?? defaultProjectExists)(projectId))) {
    return Response.json({ error: "unknown project" }, { status: 404 });
  }
  deps.background(async () => {
    try {
      console.info(`cron worker ${projectId}`, JSON.stringify(await runWorker(projectId, deps)));
    } catch (e) {
      console.error(`cron worker for ${projectId} failed`, e);
    }
  });
  return Response.json({ accepted: projectId }, { status: 202 });
}
