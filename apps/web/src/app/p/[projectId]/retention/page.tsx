import { connection } from "next/server";
import { Suspense } from "react";
import { parseFilters } from "@/server/analytics/filters";
import { getRetention, RETENTION_WEEKS } from "@/server/analytics/retention";
import { requireProjectAccess } from "@/server/projects";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCount, formatPercent } from "@/lib/format";
import { EmptyState } from "../empty-state";
import { FilterBar } from "../filter-bar";

export const metadata = { title: "Retention" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

const weekLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export default function RetentionPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<RetentionSkeleton />}>
      <RetentionContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function RetentionSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

/**
 * Heatmap shade: `accent` over the panel at an opacity that grows with the rate, from 6% to
 * MAX_SHADE. The cap keeps `text` readable on every cell (>= 4.5:1 in both themes: 4.91 dark,
 * 6.64 light at the cap); switching to `bg` text above 60% opacity would give only 2.4 to 2.9:1.
 */
const MIN_SHADE = 0.06;
const MAX_SHADE = 0.65;
const shade = (rate: number) => MIN_SHADE + Math.min(Math.max(rate, 0), 1) * (MAX_SHADE - MIN_SHADE);

/** A cell shaded by its share; not-yet-measurable cells stay blank. */
function Cell({ rate }: { rate: number | null }) {
  if (rate === null) {
    return (
      <Td align="right">
        <span className="sr-only">Not yet</span>
      </Td>
    );
  }
  return (
    <Td
      align="right"
      className="border-l border-bg"
      style={{ backgroundColor: `color-mix(in srgb, var(--accent) ${(shade(rate) * 100).toFixed(1)}%, transparent)` }}
    >
      {formatPercent(rate, 0)}
    </Td>
  );
}

async function RetentionContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  await requireProjectAccess(projectId);
  const f = parseFilters(projectId, await searchParams);
  const { cohorts } = await getRetention({ projectId, client: f.client, includeSynthetic: f.includeSynthetic });

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[15px] font-semibold">Retention</h1>
        <FilterBar days={f.days} client={f.client} synthetic={f.includeSynthetic} />
      </div>
      <div className="text-[13px] text-text-muted">
        <p>Identified users only.</p>
        <p>The date range doesn&apos;t apply here: showing the last 9 weekly cohorts.</p>
      </div>

      {cohorts.every((c) => c.size === 0) ? (
        <EmptyState
          title="No identified users in the last 9 weeks"
          body="Retention needs users your MCP server identifies. Try another client, or call identify with a user ID."
        />
      ) : (
        <Panel>
          <Table>
            <caption className="sr-only">
              Weekly cohorts by first session (UTC weeks starting Monday): share of each cohort with a session in each
              later week
            </caption>
            <thead>
              <tr>
                <Th>Cohort (week of)</Th>
                <Th align="right">Users</Th>
                {Array.from({ length: RETENTION_WEEKS }, (_, k) => (
                  <Th key={k} align="right">
                    Week {k}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cohorts.map((c) => (
                <Tr key={c.week}>
                  <Td rowHeader>
                    <time dateTime={c.week}>{weekLabel(c.week)}</time>
                  </Td>
                  <Td align="right">{formatCount(c.size)}</Td>
                  {c.pct.map((p, k) => (
                    <Cell key={k} rate={p} />
                  ))}
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
    </div>
  );
}
