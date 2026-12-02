import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Target,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { requireProjectAccess } from "@/server/projects";
import { listIntents } from "@/server/intents/store";
import {
  adjacentSessions,
  getSessionTimeline,
} from "@/server/sessions/queries";
import { Chip } from "@/components/chip";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { InferredBadge } from "../../inferred-badge";
import { intentLabel } from "../../intent-filter";
import { LabellingStatus } from "../../labelling-status";
import { formatDateTimeUtc, formatTimeUtc } from "../format";
import {
  clientLabel,
  flagTags,
  formatDuration,
  showSessionNav,
  timelineRow,
  type Tone,
} from "../view-model";

type Props = {
  params: Promise<{ projectId: string; sessionId: string }>;
};

const ICONS: Record<Tone, LucideIcon> = {
  tool: Wrench,
  error: CircleAlert,
  widget: AppWindow,
  conversion: Target,
  system: CircleDot,
};

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-accent";
const LINK = cn("text-accent underline-offset-2 hover:underline", FOCUS);

export default function SessionPage(props: Props) {
  return (
    <Suspense fallback={<TimelineSkeleton />}>
      <Timeline {...props} />
    </Suspense>
  );
}

function TimelineSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-4 w-96" />
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

function prettyArgs(args: string): string {
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

async function Timeline({ params }: Props) {
  await connection();
  const { projectId: project, sessionId } = await params;
  const { canWrite } = await requireProjectAccess(project);

  const [session, adj, intents] = await Promise.all([
    getSessionTimeline({ projectId: project, sessionId }),
    adjacentSessions({ projectId: project, sessionId }),
    listIntents(project, { includeMerged: true }),
  ]);
  if (!session) notFound();

  const link = (id: string) =>
    `/p/${encodeURIComponent(project)}/sessions/${id}`;
  const disabled = "text-text-muted";

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[13px]">
        <Link
          href={`/p/${encodeURIComponent(project)}/sessions`}
          className={cn("inline-flex items-center gap-1 rounded-sm", LINK)}
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          All sessions
        </Link>
      </p>
      <Panel className="flex flex-col gap-1.5 px-4 py-3">
        <h1 className="flex flex-wrap items-center gap-2 text-[19px] font-semibold">
          {session.actor}
          {session.isSynthetic && <Chip>Synthetic</Chip>}
        </h1>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text-muted tabular-nums">
          <span>{clientLabel(session.client)}</span>
          <span aria-hidden>·</span>
          <span>{formatDateTimeUtc(session.startedAt)}</span>
          <span aria-hidden>·</span>
          <span>{formatDuration(session.durationMs)}</span>
          <span aria-hidden>·</span>
          <span>{session.toolCalls} tool calls</span>
          <span aria-hidden>·</span>
          <span className={session.errors > 0 ? "text-bad" : undefined}>
            {session.errors} errors
          </span>
          <span aria-hidden>·</span>
          <span>{session.uiActions} UI actions</span>
        </p>
        {session.intentId && (
          <p className="text-[13px]">
            <span className="font-medium">
              {intentLabel(intents, session.intentId)}
            </span>
            {session.goal && (
              <span className="text-text-muted"> · {session.goal}</span>
            )}
            {session.provisional && (
              <span className="ml-1 text-text-muted">(provisional)</span>
            )}
            <InferredBadge />
          </p>
        )}
      </Panel>
      <div className="empty:hidden">
        <LabellingStatus projectId={project} canWrite={canWrite} />
      </div>
      {showSessionNav(adj) && (
        <nav
          aria-label="Sessions for this user"
          className="flex gap-6 text-[13px]"
        >
          {adj.previousId ? (
            <Link
              href={link(adj.previousId)}
              className={cn("inline-flex items-center gap-1 rounded-sm", LINK)}
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              Previous session for this user
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className={cn("inline-flex items-center gap-1", disabled)}
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              Previous session for this user
            </span>
          )}
          {adj.nextId ? (
            <Link
              href={link(adj.nextId)}
              className={cn("inline-flex items-center gap-1 rounded-sm", LINK)}
            >
              Next session for this user
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className={cn("inline-flex items-center gap-1", disabled)}
            >
              Next session for this user
              <ArrowRight className="size-3.5" aria-hidden />
            </span>
          )}
        </nav>
      )}

      <Panel>
        <ol className="divide-y divide-border text-[13px]">
          {session.events.map((e) => {
            const row = timelineRow(e);
            const Icon = ICONS[row.tone];
            const body = (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {e.args ? (
                  <ChevronRight
                    className="size-3.5 shrink-0 text-text-muted transition-transform group-open:rotate-90"
                    aria-hidden
                  />
                ) : (
                  <span aria-hidden className="size-3.5 shrink-0" />
                )}
                <time
                  dateTime={e.timestamp}
                  className="w-20 shrink-0 font-mono text-xs tabular-nums text-text-muted"
                >
                  {formatTimeUtc(e.timestamp)}
                </time>
                <Icon
                  className={cn(
                    "size-3.5 shrink-0",
                    row.tone === "error" ? "text-bad" : "text-text-muted",
                  )}
                  aria-hidden
                />
                <span className="sr-only">{row.tag}</span>
                <span className="font-medium">{row.primary}</span>
                {row.primary !== row.tag && (
                  <span
                    aria-hidden
                    className="font-mono text-xs text-text-muted"
                  >
                    {row.tag}
                  </span>
                )}
                {flagTags(e).map((t) => (
                  <Chip key={t.label} tone="warn" title={t.title}>
                    {t.label}
                  </Chip>
                ))}
                {row.detail && (
                  <span
                    className={cn(
                      "tabular-nums",
                      row.tone === "error" ? "text-bad" : "text-text-muted",
                    )}
                  >
                    {row.detail}
                  </span>
                )}
              </span>
            );
            return (
              <li key={e.eventId} className="px-3 py-1.5">
                {e.args ? (
                  <details className="group">
                    <summary
                      className={cn(
                        "cursor-pointer list-none rounded-sm [&::-webkit-details-marker]:hidden",
                        FOCUS,
                      )}
                    >
                      {body}
                    </summary>
                    <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-bg p-3 font-mono text-xs">
                      {prettyArgs(e.args)}
                    </pre>
                  </details>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ol>
      </Panel>
    </div>
  );
}
