import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { parseFilters } from "@/server/analytics/filters";
import { stepLabel, stepOptions } from "@/server/analytics/funnels";
import { listFunnels } from "@/server/funnels-store";
import { requireProjectAccess } from "@/server/projects";
import { EmptyState } from "../empty-state";
import { filterQuery } from "../filter-bar";
import { SetDefaultButton } from "./set-default-button";
import { FunnelBuilder } from "./funnel-builder";
import { windowLabel } from "./format";

export const metadata = { title: "Funnels" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

const LINK = "rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";
const created = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default function FunnelsPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<FunnelsSkeleton />}>
      <FunnelsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function FunnelsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <Skeleton className="h-5 w-32" />
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

async function FunnelsContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  const { canWrite } = await requireProjectAccess(projectId);
  const f = parseFilters(projectId, await searchParams);
  const query = filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic });
  const [funnels, options] = await Promise.all([
    listFunnels(projectId),
    canWrite ? stepOptions(projectId) : Promise.resolve(null),
  ]);
  const base = `/p/${encodeURIComponent(projectId)}/funnels`;

  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <h1 className="text-[15px] font-semibold">Funnels</h1>
        <p className="mt-0.5 text-[13px] text-text-muted">Where people drop off between the steps you care about.</p>
      </div>

      {funnels.length === 0 ? (
        <EmptyState
          title="No funnels yet"
          body={canWrite ? "Create one below from the tools, widget actions and events your app sends." : "This project has no saved funnels."}
        />
      ) : (
        <Panel>
          <Table>
            <caption className="sr-only">Saved funnels</caption>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Steps</Th>
                <Th>Window</Th>
                <Th>Created</Th>
                <Th>Default</Th>
              </tr>
            </thead>
            <tbody>
              {funnels.map((fn) => (
                <Tr key={fn.id}>
                  <Td rowHeader className="whitespace-nowrap">
                    <Link href={`${base}/${encodeURIComponent(fn.id)}?${query}`} className={`font-medium ${LINK}`}>
                      {fn.name}
                    </Link>
                  </Td>
                  <Td className="min-w-48 break-words font-mono text-xs text-text-muted">
                    {fn.steps.map(stepLabel).join(" → ")}
                  </Td>
                  <Td className="whitespace-nowrap text-text-muted">{windowLabel(fn)}</Td>
                  <Td className="whitespace-nowrap text-text-muted">{created(fn.createdAt)}</Td>
                  <Td className="whitespace-nowrap">
                    {fn.isDefault ? (
                      <Chip>Default</Chip>
                    ) : (
                      canWrite && <SetDefaultButton projectId={projectId} funnelId={fn.id} />
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}

      {options && <FunnelBuilder projectId={projectId} options={options} />}
    </div>
  );
}
