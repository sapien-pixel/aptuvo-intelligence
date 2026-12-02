import { connection } from "next/server";
import { Suspense } from "react";
import { CONVERSION_CLIENTS, type ConversionClient, getConversions } from "@/server/analytics/conversions";
import { parseFilters } from "@/server/analytics/filters";
import { foldCounts } from "@/server/intents/merge";
import { getKeyConversion } from "@/server/key-conversion";
import { requireProjectAccess } from "@/server/projects";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { KeyNumber } from "@/components/key-number";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCount, formatPercent } from "@/lib/format";
import { EmptyState } from "../empty-state";
import { FilterBar } from "../filter-bar";
import { intentLabel, loadIntentFilter } from "../intent-filter";
import { clientLabel } from "../sessions/view-model";

export const metadata = { title: "Conversions" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

const label = (c: ConversionClient) => (c === "unattributed" ? "Unattributed" : clientLabel(c));

export default function ConversionsPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<ConversionsSkeleton />}>
      <ConversionsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function ConversionsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-7 w-80" />
      </div>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16" />
        ))}
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}

async function ConversionsContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  await requireProjectAccess(projectId);
  const { f, all, active, intent } = await loadIntentFilter(projectId, parseFilters(projectId, await searchParams));
  const [c, key] = await Promise.all([getConversions(f), getKeyConversion(projectId)]);
  const keyEvent = key.name === null ? null : (c.events.find((e) => e.name === key.name) ?? null);
  const setup = `/p/${encodeURIComponent(projectId)}/setup`;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[15px] font-semibold">Conversions</h1>
        <FilterBar days={f.days} client={f.client} synthetic={f.includeSynthetic} intents={active} intent={intent} />
      </div>
      <div className="text-[13px] text-text-muted">
        <p>Identified users only. Credited to the session it happened in, or the user&apos;s last session within 7 days.</p>
        <p>
          Rate = users who converted ÷ {formatCount(c.identifiedActive)} identified users with a session in this range.
        </p>
      </div>

      {c.events.length === 0 ? (
        <EmptyState
          title="No conversions in this range"
          body="Conversions appear here once your MCP server sends track events for identified users. Try a longer range or another client."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <KeyNumber
              label={key.name ? `Key conversion rate · ${key.name}` : "Key conversion rate"}
              value={keyEvent ? keyEvent.rate : null}
              format="percent"
              delta={null}
              emptyText={key.name === null ? "Set a key conversion →" : undefined}
              href={key.name === null ? setup : undefined}
              hint="Users who converted ÷ identified users with a session in this range."
            />
            <KeyNumber label="Key conversion users" value={keyEvent ? keyEvent.users : null} format="count" delta={null} />
            <KeyNumber label="Key conversion count" value={keyEvent ? keyEvent.count : null} format="count" delta={null} />
            <KeyNumber label="Identified users" value={c.identifiedActive} format="count" delta={null} />
          </div>
          <Panel>
            <Table compact>
              <caption className="sr-only">Conversions by event name, with the split by client and intent</caption>
              <thead>
                <tr>
                  <Th>Event</Th>
                  <Th align="right">Count</Th>
                  <Th align="right">Users</Th>
                  <Th align="right">Rate</Th>
                  {CONVERSION_CLIENTS.map((client) => (
                    <Th key={client} align="right">
                      {label(client)}
                    </Th>
                  ))}
                  <Th>By intent</Th>
                </tr>
              </thead>
              <tbody>
                {c.events.map((e) => (
                  <Tr key={e.name} className="align-top">
                    <Td rowHeader className="whitespace-nowrap font-mono">
                      {e.name || "(unnamed)"}
                      {key.name === e.name && (
                        <Chip tone="accent" className="ml-2 font-sans">
                          Key
                        </Chip>
                      )}
                    </Td>
                    <Td align="right">{formatCount(e.count)}</Td>
                    <Td align="right">{formatCount(e.users)}</Td>
                    <Td align="right">{formatPercent(e.rate)}</Td>
                    {e.byClient.map((b) => (
                      <Td key={b.client} align="right">
                        {formatCount(b.count)}
                      </Td>
                    ))}
                    <Td className="text-xs text-text-muted">
                      <ul>
                        {foldCounts(all, e.byIntent, (a, b) => ({ ...a, count: a.count + b.count })).map((b) => (
                          <li key={b.intentId}>
                            {intentLabel(all, b.intentId)}: <span className="tabular-nums text-text">{formatCount(b.count)}</span>
                          </li>
                        ))}
                      </ul>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Panel>
        </>
      )}
    </div>
  );
}
