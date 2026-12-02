import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { FunnelBars } from "@/components/charts/funnel-bars";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCount, formatPercent } from "@/lib/format";
import { parseFilters } from "@/server/analytics/filters";
import { type FunnelResult, runFunnel, stepOptions } from "@/server/analytics/funnels";
import { type Funnel, getFunnel } from "@/server/funnels-store";
import { foldCounts } from "@/server/intents/merge";
import type { Intent } from "@/server/intents/store";
import { requireProjectAccess } from "@/server/projects";
import { EmptyState } from "../../empty-state";
import { FilterBar, filterQuery } from "../../filter-bar";
import { intentLabel, loadIntentFilter } from "../../intent-filter";
import { clientLabel } from "../../sessions/view-model";
import { FunnelBuilder } from "../funnel-builder";
import { windowLabel } from "../format";

export const metadata = { title: "Funnel" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string; funnelId: string }>; searchParams: SP };

const LINK = "rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";

export default function FunnelPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<FunnelSkeleton />}>
      <FunnelContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function FunnelSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

async function FunnelContent({ params, searchParams }: Props) {
  await connection();
  const { projectId, funnelId } = await params;
  const { canWrite } = await requireProjectAccess(projectId);
  const funnel = await getFunnel(projectId, funnelId);
  if (!funnel) notFound();
  const { f, all, active, intent } = await loadIntentFilter(projectId, parseFilters(projectId, await searchParams));
  const [result, options] = await Promise.all([
    runFunnel(f, funnel),
    canWrite ? stepOptions(projectId) : Promise.resolve(null),
  ]);
  const query = filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic, intent });
  const base = `/p/${encodeURIComponent(projectId)}`;
  const unit = funnel.windowKind === "session" ? "sessions" : "users";

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <p className="text-xs">
            <Link href={`${base}/funnels?${query}`} className={LINK}>
              ← All funnels
            </Link>
          </p>
          <h1 className="text-[15px] font-semibold">{funnel.name}</h1>
        </div>
        <FilterBar days={f.days} client={f.client} synthetic={f.includeSynthetic} intents={active} intent={intent} />
      </div>
      <p className="text-[13px] text-text-muted">
        {windowLabel(funnel)}. Counts {unit} that did the steps in order
        {funnel.windowKind === "user" ? " (identified users only)" : ""}.
      </p>

      {result.steps[0].count === 0 ? (
        <EmptyState
          title={`No ${unit} reached the first step in this range`}
          body="Try a longer range or another client, or check the first step's name."
        />
      ) : (
        <>
          <Steps result={result} funnel={funnel} unit={unit} sessionsHref={`${base}/sessions`} query={query} />
          <div className="flex flex-col gap-2.5">
            <ByClient result={result} />
            <ByIntent result={result} all={all} />
          </div>
        </>
      )}

      {options && <FunnelBuilder projectId={projectId} options={options} funnel={funnel} />}
    </div>
  );
}

const FLAG_HINT =
  "Share of units that reached this step with at least one flagged tool call. In user-window funnels a user counts if any of their calls in the window was flagged.";

function Steps({
  result,
  funnel,
  unit,
  sessionsHref,
  query,
}: {
  result: FunnelResult;
  funnel: Funnel;
  unit: string;
  sessionsHref: string;
  query: string;
}) {
  return (
    <Panel title="Steps">
      <div className="p-2">
        <FunnelBars steps={result.steps.map((s) => ({ label: s.label, count: s.count }))} />
      </div>
      <Table compact>
        <caption className="sr-only">Funnel steps, with counts and conversion from the first and previous step</caption>
        <thead>
          <tr>
            <Th>Step</Th>
            <Th align="right">{unit === "sessions" ? "Sessions" : "Users"}</Th>
            <Th align="right">From first</Th>
            <Th align="right">From previous</Th>
            <Th align="right">Drop-off</Th>
            <Th align="right">Flagged</Th>
          </tr>
        </thead>
        <tbody>
          {result.steps.map((s, i) => {
            const step = funnel.steps[i];
            const prev = i > 0 ? result.steps[i - 1].count : null;
            return (
              <Tr key={i}>
                <Td rowHeader className="whitespace-nowrap">
                  <span className="tabular-nums text-text-muted">{i + 1}. </span>
                  {step.kind === "tool" ? (
                    // Simplification allowed by the spec: links to sessions with this tool, not "dropped here".
                    <Link
                      href={`${sessionsHref}?tool=${encodeURIComponent(step.tool)}&${query}`}
                      className={`font-mono ${LINK}`}
                    >
                      {s.label}
                    </Link>
                  ) : (
                    <span className="font-mono">{s.label}</span>
                  )}
                  <span className="ml-2 text-xs text-text-muted">
                    {step.kind === "tool" ? "tool call" : step.kind === "widget" ? "widget action" : "conversion event"}
                  </span>
                </Td>
                <Td align="right">{formatCount(s.count)}</Td>
                <Td align="right">{i > 0 ? formatPercent(s.fromFirst) : "–"}</Td>
                <Td align="right">{i > 0 ? formatPercent(s.fromPrev) : "–"}</Td>
                <Td align="right">
                  {prev !== null && prev > s.count ? (
                    <>
                      {formatCount(prev - s.count)} ({formatPercent(prev > 0 ? (prev - s.count) / prev : null)})
                    </>
                  ) : (
                    "–"
                  )}
                </Td>
                <Td align="right">
                  {s.flaggedRate !== null && s.flaggedRate > 0 ? (
                    <Chip tone="warn">
                      {formatPercent(s.flaggedRate)}
                    </Chip>
                  ) : (
                    "–"
                  )}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
      {result.steps.some((s) => s.flaggedRate !== null && s.flaggedRate > 0) && (
        <p className="border-t border-border px-3 py-2 text-xs text-text-muted">Flagged: {FLAG_HINT}</p>
      )}
    </Panel>
  );
}

function Breakdown({
  title,
  caption,
  first,
  result,
  rows,
}: {
  title: string;
  caption: string;
  first: string;
  result: FunnelResult;
  rows: { key: string; label: string; counts: number[] }[];
}) {
  return (
    <Panel title={title}>
      <Table compact>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <Th>{first}</Th>
            {result.steps.map((s, i) => (
              <Th key={i} align="right" className="max-w-40 break-words font-mono normal-case">
                {i + 1}. {s.label}
              </Th>
            ))}
            <Th align="right">First → last</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const last = r.counts[r.counts.length - 1];
            return (
              <Tr key={r.key}>
                <Td rowHeader className="whitespace-nowrap font-medium">
                  {r.label}
                </Td>
                {r.counts.map((n, i) => (
                  <Td key={i} align="right">
                    {formatCount(n)}
                  </Td>
                ))}
                <Td align="right">{formatPercent(r.counts[0] > 0 ? last / r.counts[0] : null)}</Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
    </Panel>
  );
}

function ByClient({ result }: { result: FunnelResult }) {
  return (
    <Breakdown
      title="By client"
      caption="Funnel counts per client"
      first="Client"
      result={result}
      rows={result.byClient.map((c) => ({ key: c.client, label: clientLabel(c.client), counts: c.counts }))}
    />
  );
}

function ByIntent({ result, all }: { result: FunnelResult; all: Intent[] }) {
  const rows = foldCounts(all, result.byIntent, (a, b) => ({ ...a, counts: a.counts.map((n, i) => n + b.counts[i]) }));
  if (rows.length === 0) return null;
  return (
    <Breakdown
      title="By intent"
      caption="Funnel counts per session intent"
      first="Intent"
      result={result}
      rows={rows.map((r) => ({ key: r.intentId, label: intentLabel(all, r.intentId), counts: r.counts }))}
    />
  );
}
