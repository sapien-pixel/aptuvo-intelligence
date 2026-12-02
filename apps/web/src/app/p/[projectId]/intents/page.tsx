import { connection } from "next/server";
import { Suspense } from "react";
import { getIntentDetails, type IntentDetail, getIntentStats } from "@/server/analytics/intents";
import { parseFilters } from "@/server/analytics/filters";
import { listIntents } from "@/server/intents/store";
import { getKeyConversion } from "@/server/key-conversion";
import { requireProjectAccess } from "@/server/projects";
import { Table, Th } from "@/components/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { Panel } from "@/components/panel";
import { EmptyState } from "../empty-state";
import { FilterBar, filterQuery } from "../filter-bar";
import { InferredBadge } from "../inferred-badge";
import { LabellingStatus } from "../labelling-status";
import { IntentRow } from "./intent-row";

export const metadata = { title: "Intents" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

export default function IntentsPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<IntentsSkeleton />}>
      <IntentsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function IntentsContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  const { canWrite } = await requireProjectAccess(projectId);
  const f = parseFilters(projectId, await searchParams);
  const keyConversion = (await getKeyConversion(projectId)).name;
  const [stats, active] = await Promise.all([getIntentStats(f, keyConversion), listIntents(projectId)]);
  const details = await getIntentDetails(
    f,
    await listIntents(projectId, { includeMerged: true }),
    stats.map((s) => s.intentId),
  );
  const query = filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic });
  const total = stats.reduce((n, s) => n + s.sessions, 0);
  const max = Math.max(...stats.map((s) => s.sessions), 1);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="flex items-center text-[15px] font-semibold">
          Intents
          <InferredBadge />
        </h1>
        <FilterBar days={f.days} client={f.client} synthetic={f.includeSynthetic} />
      </div>
      <div className="empty:hidden">
        <LabellingStatus projectId={projectId} canWrite={canWrite} />
      </div>

      {stats.length === 0 ? (
        <EmptyState
          title="No labelled sessions in this range yet."
          body="Intents appear here as sessions are labelled. Try a longer range or another client."
        />
      ) : (
        <Panel>
          <Table>
            <caption className="sr-only">Intents by sessions</caption>
            <thead>
              <tr>
                <Th>Intent</Th>
                <Th align="right">Sessions</Th>
                <Th>Share</Th>
                <Th align="right">Trend</Th>
                <Th align="right">Success</Th>
                <Th align="right">Made-up ID</Th>
                {keyConversion && <Th align="right">Converts</Th>}
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            {stats.map((s) => (
              <IntentRow
                key={s.intentId}
                projectId={projectId}
                stat={s}
                detail={details.get(s.intentId) as IntentDetail}
                share={total > 0 ? s.sessions / total : 0}
                barFill={s.sessions / max}
                mergeTargets={active.filter((a) => a.id !== s.intentId).map((a) => ({ id: a.id, label: a.label }))}
                canWrite={canWrite}
                showConverts={keyConversion !== null}
                query={query}
              />
            ))}
          </Table>
          {keyConversion === null && (
            <p className="border-t border-border px-4 py-2.5 text-[13px] text-text-muted">Choose a key conversion in Setup.</p>
          )}
        </Panel>
      )}
    </div>
  );
}

function IntentsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}
