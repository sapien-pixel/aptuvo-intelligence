import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { parseFilters, parseSessionExtras } from "@/server/analytics/filters";
import { requireProjectAccess } from "@/server/projects";
import { listSessions } from "@/server/sessions/queries";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "../empty-state";
import { FilterBar, filterQuery } from "../filter-bar";
import { InferredBadge } from "../inferred-badge";
import { intentLabel, loadIntentFilter } from "../intent-filter";
import { LabellingStatus } from "../labelling-status";
import { PAGE_SIZE, Pager, parseOffset } from "../pagination";
import { formatDateTimeUtc } from "./format";
import { clientLabel, formatDuration } from "./view-model";

export const metadata = { title: "Sessions" };

type SP = Promise<Record<string, string | string[] | undefined>>;

type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

export default function SessionsPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<SessionsSkeleton />}>
      <Sessions params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function SessionsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

const LINK =
  "text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";

async function Sessions({ params, searchParams }: Props) {
  await connection();
  const { projectId: project } = await params;
  const { canWrite } = await requireProjectAccess(project);
  const sp = await searchParams;
  const parsed = parseFilters(project, sp);
  const { f, all, active, intent } = await loadIntentFilter(project, parsed);
  const extra = parseSessionExtras(sp);
  const offset = parseOffset(sp);
  // One extra row tells whether there is a next page.
  const rows = await listSessions({
    ...f,
    flag: extra.flag,
    actor: extra.actor,
    tool: extra.tool,
    limit: PAGE_SIZE + 1,
    offset,
  });
  const sessions = rows.slice(0, PAGE_SIZE);
  const base = `/p/${encodeURIComponent(project)}/sessions`;
  const pageQuery = filterQuery({
    days: f.days,
    client: f.client,
    synthetic: f.includeSynthetic,
    intent,
    ...extra,
  });
  const clear = (drop: "actor" | "tool") =>
    `${base}?${filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic, intent, ...extra, [drop]: undefined })}`;
  const chips = [
    extra.actor && {
      key: "actor",
      label: `Actor: ${extra.actor}`,
      href: clear("actor"),
    },
    extra.tool && {
      key: "tool",
      label: `Tool: ${extra.tool}`,
      href: clear("tool"),
    },
  ].filter((c): c is { key: string; label: string; href: string } =>
    Boolean(c),
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[15px] font-semibold">Sessions</h1>
        <FilterBar
          days={f.days}
          client={f.client}
          synthetic={f.includeSynthetic}
          extra={extra}
          withFlag
          intents={active}
          intent={intent}
        />
      </div>
      <div className="empty:hidden">
        <LabellingStatus projectId={project} canWrite={canWrite} />
      </div>
      {chips.length > 0 && (
        <p className="flex flex-wrap gap-2 text-[13px]">
          {chips.map((c) => (
            <Chip key={c.key} className="gap-2 text-text">
              {c.label}
              <Link
                href={c.href}
                aria-label={`Clear ${c.key} filter`}
                className={`rounded-sm ${LINK}`}
              >
                Clear
              </Link>
            </Chip>
          ))}
        </p>
      )}

      {sessions.length === 0 && offset > 0 ? (
        <p className="text-[13px]">
          No more sessions.{" "}
          <Link href={`?${pageQuery}`} className={LINK}>
            Back to the first page
          </Link>
        </p>
      ) : sessions.length === 0 ? (
        <EmptyState
          title="No sessions in this range"
          body="Try a longer range, another client, or showing synthetic sessions."
        />
      ) : (
        <Panel>
          <Table compact className="min-w-[1100px] table-fixed">
            <caption className="sr-only">
              Sessions, newest first (times in UTC)
            </caption>
            <colgroup>
              <col className="w-[16%]" />
              <col className="w-[19%]" />
              <col className="w-[8%]" />
              <col className="w-[16%]" />
              <col className="w-[9%]" />
              <col className="w-[8%]" />
              <col className="w-[6%]" />
              <col className="w-[8%]" />
              <col className="w-[10%]" />
            </colgroup>
            <thead>
              <tr>
                <Th>Actor</Th>
                <Th>
                  Intent
                  <InferredBadge />
                </Th>
                <Th>Client</Th>
                <Th>Started (UTC)</Th>
                <Th align="right">Duration</Th>
                <Th align="right" className="whitespace-nowrap">
                  Tool calls
                </Th>
                <Th align="right">Errors</Th>
                <Th align="right">UI actions</Th>
                <Th>Flags</Th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const flagged = s.unknownToolCalls + s.fabricatedCalls;
                return (
                  <Tr
                    key={s.sessionId}
                    href={`/p/${encodeURIComponent(project)}/sessions/${s.sessionId}`}
                  >
                    <Td
                      rowHeader
                      truncate
                      className={cn("font-medium", s.isSynthetic && "py-1")}
                    >
                      {s.isSynthetic ? (
                        <span className="flex h-5 items-center gap-2">
                          <span className="truncate" title={s.actor}>
                            {s.actor}
                          </span>
                          <Chip className="shrink-0">Synthetic</Chip>
                        </span>
                      ) : (
                        s.actor
                      )}
                    </Td>
                    <Td truncate>
                      {s.intentId ? (
                        <>
                          {intentLabel(all, s.intentId)}
                          {s.provisional && (
                            <span className="ml-1 text-xs text-text-muted">
                              (provisional)
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-text-muted">–</span>
                      )}
                    </Td>
                    <Td>{clientLabel(s.client)}</Td>
                    <Td className="whitespace-nowrap">
                      {formatDateTimeUtc(s.startedAt)}
                    </Td>
                    <Td align="right">{formatDuration(s.durationMs)}</Td>
                    <Td align="right">{s.toolCalls}</Td>
                    <Td
                      align="right"
                      className={s.errors > 0 ? "text-bad" : undefined}
                    >
                      {s.errors}
                    </Td>
                    <Td align="right">{s.uiActions}</Td>
                    <Td>
                      {flagged > 0 ? (
                        <span className="flex h-5 items-center">
                          <Chip
                            tone="warn"
                            title={`${s.unknownToolCalls} unknown tool, ${s.fabricatedCalls} suspected made-up ID`}
                            className="relative z-10 align-middle whitespace-nowrap"
                          >
                            {flagged} flagged
                          </Chip>
                        </span>
                      ) : (
                        <span className="text-text-muted">–</span>
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
          <div className="px-3 pb-1.5 [&>nav]:mt-1.5">
            <Pager
              query={pageQuery}
              offset={offset}
              shown={sessions.length}
              hasMore={rows.length > PAGE_SIZE}
            />
          </div>
        </Panel>
      )}
    </div>
  );
}
