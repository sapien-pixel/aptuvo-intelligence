import { connection } from "next/server";
import { Suspense } from "react";
import { KeyNumber } from "@/components/key-number";
import { Panel } from "@/components/panel";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { formatPercent } from "@/lib/format";
import { parseFilters } from "@/server/analytics/filters";
import { getOverview } from "@/server/analytics/overview";
import { requireProjectAccess } from "@/server/projects";
import { EmptyState } from "../empty-state";
import { FilterBar, filterQuery } from "../filter-bar";
import { clientLabel } from "../sessions/view-model";
import { ClientChart, DailyChart } from "./charts";

export const metadata = { title: "Overview" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

const num = (n: number) => n.toLocaleString("en-US");

export default function OverviewPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<OverviewSkeleton />}>
      <OverviewContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const STRIP = "grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-6";

async function OverviewContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  await requireProjectAccess(projectId);
  const f = parseFilters(projectId, await searchParams);
  const o = await getOverview(f);
  const query = filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic });
  const sessionsHref = `/p/${encodeURIComponent(projectId)}/sessions`;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[15px] font-semibold">Overview</h1>
        <FilterBar days={f.days} client={f.client} synthetic={f.includeSynthetic} />
      </div>

      <section aria-label="Key numbers" className={STRIP}>
        <KeyNumber
          label="Users"
          value={o.users}
          format="count"
          delta={null}
          hint="Anonymous visitors can't be linked across sessions, so this may over-count."
        />
        <KeyNumber
          label="Sessions"
          value={o.sessions}
          format="count"
          delta={null}
          hint="Activity per user and client, split after 30 idle minutes."
        />
        <KeyNumber
          label="Returning users"
          value={o.returningUsers}
          format="count"
          delta={null}
          hint="Identified users only. Sessions on 2 or more distinct UTC days, at least one in this range."
        />
        <KeyNumber
          label="Median session"
          value={o.medianSessionMs}
          format="duration"
          delta={null}
          hint="Time from a session's first event to its last."
        />
        <KeyNumber
          label="Error rate"
          value={o.errorRate}
          format="percent"
          delta={null}
          hint="Share of tool calls that returned an error."
        />
        <KeyNumber
          label="Failure rate"
          value={o.failureRate}
          format="percent"
          delta={null}
          href={`${sessionsHref}?flag=any&${query}`}
          hint="Sessions with at least one flagged tool call (Unknown tool or Suspected made-up ID) ÷ sessions."
        />
      </section>

      {o.sessions === 0 ? (
        <EmptyState
          title="No sessions in this range"
          body="Try a longer range or another client. New sessions appear here once your MCP server sends events."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[1.6fr_1fr]">
            <Panel title="Sessions and users per day" action="UTC days, by session start">
              <div className="px-2 pt-2 pb-1">
                <DailyChart data={o.daily} />
              </div>
            </Panel>
            <Panel title="Sessions by client" action="Which AI client ran the session">
              <div className="px-2 pt-2 pb-1">
                <ClientChart data={o.byClient.map((c) => ({ label: clientLabel(c.client), sessions: c.sessions }))} />
              </div>
            </Panel>
          </div>

          {o.topTools.length === 0 ? (
            <Panel title="Top tools" action="Top 10 by calls">
              <EmptyState title="No tool calls in this range" body="Sessions here had no tool calls." />
            </Panel>
          ) : (
            <Panel title="Top tools" action="Top 10 by calls">
              <Table>
                <caption className="sr-only">Top 10 tools by calls</caption>
                <thead>
                  <tr>
                    <Th>Tool</Th>
                    <Th align="right">Calls</Th>
                    <Th align="right">Error %</Th>
                    <Th align="right">p50</Th>
                    <Th align="right">p95</Th>
                    <Th align="right">
                      Flagged %
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {o.topTools.map((t) => (
                    <Tr key={t.tool}>
                      <th scope="row" className="px-3 py-1.5 text-left font-mono font-medium text-text">
                        {t.tool || "(unnamed)"}
                      </th>
                      <Td align="right">{num(t.calls)}</Td>
                      <Td align="right">{formatPercent(t.errorRate)}</Td>
                      <Td align="right">{num(t.p50Ms)} ms</Td>
                      <Td align="right">{num(t.p95Ms)} ms</Td>
                      <Td align="right">{formatPercent(t.flaggedRate)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <p className="border-t border-border px-3 py-2 text-xs text-text-muted">
                Flagged %: calls flagged as Unknown tool or Suspected made-up ID.
              </p>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className={STRIP}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex h-[66px] flex-col justify-between rounded-lg border border-border bg-panel px-3 pt-2.5 pb-2.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-20" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[1.6fr_1fr]">
        {[0, 1].map((i) => (
          <div key={i} className="h-[280px] rounded-lg border border-border bg-panel p-4">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="mt-4 h-[200px] w-full" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        <Skeleton className="h-3.5 w-24" />
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-3.5 w-full" />
        ))}
      </div>
    </div>
  );
}
