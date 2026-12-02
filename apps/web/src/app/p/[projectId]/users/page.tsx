import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { parseFilters, parseSessionExtras } from "@/server/analytics/filters";
import { listUsers } from "@/server/analytics/users";
import { requireProjectAccess } from "@/server/projects";
import { Chip } from "@/components/chip";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "../empty-state";
import { FilterBar, filterQuery } from "../filter-bar";
import { PAGE_SIZE, Pager, parseOffset } from "../pagination";
import { formatDateTimeUtc } from "../sessions/format";
import { clientLabel } from "../sessions/view-model";

export const metadata = { title: "Users" };

type SP = Promise<Record<string, string | string[] | undefined>>;
type Props = { params: Promise<{ projectId: string }>; searchParams: SP };

export default function UsersPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<UsersSkeleton />}>
      <UsersContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function UsersSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-5 w-24" />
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

function traitsText(traits: Record<string, unknown>): string {
  return Object.entries(traits)
    .slice(0, 4)
    .map(
      ([k, v]) =>
        `${k}: ${(typeof v === "string" ? v : (JSON.stringify(v) ?? String(v))).slice(0, 40)}`,
    )
    .join(" · ");
}

async function UsersContent({ params, searchParams }: Props) {
  await connection();
  const { projectId } = await params;
  await requireProjectAccess(projectId);
  const sp = await searchParams;
  const f = parseFilters(projectId, sp);
  const { anon = false } = parseSessionExtras(sp);
  const offset = parseOffset(sp);
  // One extra row tells whether there is a next page.
  const rows = await listUsers({
    ...f,
    includeAnonymous: anon,
    limit: PAGE_SIZE + 1,
    offset,
  });
  const users = rows.slice(0, PAGE_SIZE);
  const q = filterQuery({
    days: f.days,
    client: f.client,
    synthetic: f.includeSynthetic,
  });
  const pageQuery = filterQuery({
    days: f.days,
    client: f.client,
    synthetic: f.includeSynthetic,
    anon,
  });
  const base = `/p/${encodeURIComponent(projectId)}`;

  const link =
    "text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[15px] font-semibold">Users</h1>
        <FilterBar
          days={f.days}
          client={f.client}
          synthetic={f.includeSynthetic}
          extra={anon ? { anon } : {}}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-text-muted">
        <p>
          Traits come from your identify() calls. Anonymous visitors can&apos;t
          be linked across sessions, so this may over-count.
        </p>
        <Link
          href={`?${filterQuery({ days: f.days, client: f.client, synthetic: f.includeSynthetic, anon: !anon })}`}
          className={`rounded-sm text-[13px] ${link}`}
        >
          {anon ? "Hide anonymous" : "Include anonymous"}
        </Link>
      </div>

      {users.length === 0 && offset > 0 ? (
        <p className="text-[13px]">
          No more users.{" "}
          <Link href={`?${pageQuery}`} className={link}>
            Back to the first page
          </Link>
        </p>
      ) : users.length === 0 ? (
        <EmptyState
          title="No users in this range"
          body="Identified users appear once your MCP server calls identify(). Try a longer range, another client, or including anonymous visitors."
        />
      ) : (
        <Panel>
          <Table compact className="min-w-[1000px] table-fixed">
            <caption className="sr-only">
              Users, most recently seen first (times in UTC)
            </caption>
            <colgroup>
              <col className="w-[17%]" />
              <col className="w-[20%]" />
              <col className="w-[17%]" />
              <col className="w-[17%]" />
              <col className="w-[8%]" />
              <col className="w-[11%]" />
              <col className="w-[10%]" />
            </colgroup>
            <thead>
              <tr>
                <Th>User</Th>
                <Th>Traits</Th>
                <Th>First seen (UTC)</Th>
                <Th>Last seen (UTC)</Th>
                <Th align="right">Sessions</Th>
                <Th align="right" className="whitespace-nowrap">
                  Conversions
                </Th>
                <Th className="whitespace-nowrap">Main client</Th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <Tr
                  key={u.actor}
                  href={`${base}/sessions?actor=${encodeURIComponent(u.actor)}&${q}`}
                >
                  <Td truncate rowHeader className="font-medium">
                    {u.userId === null ? (
                      <span className="flex h-5 items-center gap-2">
                        <span className="truncate" title={u.actor}>
                          {u.actor}
                        </span>
                        <Chip className="shrink-0">Anonymous</Chip>
                      </span>
                    ) : (
                      u.actor
                    )}
                  </Td>
                  <Td truncate className="text-text-muted">
                    {traitsText(u.traits) || "–"}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDateTimeUtc(u.firstSeen)}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDateTimeUtc(u.lastSeen)}
                  </Td>
                  <Td align="right">{u.sessions}</Td>
                  <Td align="right">{u.conversions}</Td>
                  <Td>{clientLabel(u.primaryClient)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <div className="px-3 pb-1.5 [&>nav]:mt-1.5">
            <Pager
              query={pageQuery}
              offset={offset}
              shown={users.length}
              hasMore={rows.length > PAGE_SIZE}
            />
          </div>
        </Panel>
      )}
    </div>
  );
}
