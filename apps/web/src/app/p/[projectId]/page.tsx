import Link from "next/link";
import { after, connection } from "next/server";
import { Suspense } from "react";
import { Chip } from "@/components/chip";
import { FunnelBars } from "@/components/charts/funnel-bars";
import { KeyNumber } from "@/components/key-number";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDayRange, formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getClaude } from "@/server/ai/claude";
import { getKeyConversionDaily } from "@/server/analytics/conversions";
import type { AnalyticsFilters } from "@/server/analytics/filters";
import { runFunnel } from "@/server/analytics/funnels";
import { getIntentStats } from "@/server/analytics/intents";
import { getOverview } from "@/server/analytics/overview";
import { getDefaultFunnel } from "@/server/funnels-store";
import { getInsights, getLatestInsights, refreshInsightsOnView } from "@/server/insights/store";
import { insightWindows } from "@/server/insights/window";
import { getKeyConversion } from "@/server/key-conversion";
import { requireProjectAccess } from "@/server/projects";
import { BriefingCards } from "./briefing/cards";
import { keyNumbers } from "./briefing/key-numbers";
import { RefreshButton } from "./briefing/refresh-button";
import { topIntents } from "./briefing/top-intents";
import { briefingViewModel, visibleNote } from "./briefing/view-model";
import { InferredBadge } from "./inferred-badge";
import { LabellingStatus } from "./labelling-status";

export const metadata = { title: "Briefing" };

const TOP_INTENTS = 8;
const GRID = "grid grid-cols-1 gap-2.5 lg:grid-cols-[1.35fr_1fr]";
const LINK = "rounded-sm text-text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-accent";

type Window = { from: Date; to: Date };

export default function BriefingPage({ params }: { params: Promise<{ projectId: string }> }) {
  return (
    <Suspense fallback={<BriefingSkeleton />}>
      <BriefingContent params={params} />
    </Suspense>
  );
}

async function BriefingContent({ params }: { params: Promise<{ projectId: string }> }) {
  await connection();
  const { projectId } = await params;
  const { canWrite } = await requireProjectAccess(projectId);
  const now = new Date();
  const { current, previous, windowEnd } = insightWindows(now);

  const today = await getInsights(projectId, windowEnd);
  if (!today && canWrite) {
    // Not written while the window's sessions still wait for labels; the previous row shows meanwhile.
    // It may call Claude, so only writers' views start it; the cron keeps read-only projects fresh.
    after(async () => {
      try {
        await refreshInsightsOnView({ claude: getClaude() }, projectId, now);
      } catch (e) {
        console.error("briefing refresh failed", e);
      }
    });
  }
  const insights = today ?? (await getLatestInsights(projectId));
  const vm = briefingViewModel(insights, now);
  const base = `/p/${encodeURIComponent(projectId)}`;
  const scope = { projectId, client: "all", includeSynthetic: true } as const;
  const f: AnalyticsFilters = { ...scope, ...current };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-3 text-xs">
        <p className="text-text-muted tabular-nums">Briefing · {formatDayRange(current.from, current.to)} vs prior week</p>
        <Chip>Includes synthetic</Chip>
      </div>

      <Suspense fallback={<StripSkeleton />}>
        <KeyNumberStrip f={f} previous={previous} base={base} />
      </Suspense>

      <div className={GRID}>
        <Panel className="flex flex-col px-3.5 pt-3.5 pb-2">
          <h1 className="text-[19px] font-semibold leading-snug tracking-[-0.01em] text-balance">
            {vm.headline ?? (insights ? "Briefing" : "Writing your Briefing…")}
          </h1>
          {visibleNote(vm.note, canWrite) && <p className="mt-1.5 text-[13px] text-text-muted">{visibleNote(vm.note, canWrite)}</p>}
          <div className="mt-1.5 empty:hidden">
            <LabellingStatus projectId={projectId} canWrite={canWrite} />
          </div>
          <BriefingCards projectId={projectId} cards={vm.cards} />
          <footer className="mt-auto flex items-center justify-between gap-3 border-t border-border pt-2 pl-2 text-xs text-text-muted">
            <span>{vm.footer}</span>
            <RefreshButton projectId={projectId} canWrite={canWrite} />
          </footer>
        </Panel>
        <Suspense fallback={<SideSkeleton />}>
          <SideColumn f={f} base={base} />
        </Suspense>
      </div>
    </div>
  );
}

async function KeyNumberStrip({ f, previous, base }: { f: AnalyticsFilters; previous: Window; base: string }) {
  const keyConversion = await getKeyConversion(f.projectId);
  const [now, prior, daily] = await Promise.all([
    getOverview(f),
    getOverview({ ...f, ...previous }),
    keyConversion.name
      ? getKeyConversionDaily({ ...f, from: previous.from }, keyConversion.name)
      : Promise.resolve(null),
  ]);
  const split = f.from.toISOString().slice(0, 10);
  const conversion =
    keyConversion.name && daily
      ? {
          name: keyConversion.name,
          current: daily.filter((d) => d.day >= split),
          previous: daily.filter((d) => d.day < split),
        }
      : null;
  const tiles = keyNumbers({ current: now, previous: prior, conversion, base });

  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
      {tiles.map((t) => (
        <KeyNumber
          key={t.id}
          label={t.label}
          value={t.value}
          format={t.format}
          delta={t.delta}
          series={t.setup ? undefined : t.series}
          hint={t.hint ?? undefined}
          href={t.href}
          emptyText={t.setup ? "Set a key conversion →" : undefined}
        />
      ))}
    </div>
  );
}

async function SideColumn({ f, base }: { f: AnalyticsFilters; base: string }) {
  const [funnel, keyConversion] = await Promise.all([getDefaultFunnel(f.projectId), getKeyConversion(f.projectId)]);
  const [result, stats] = await Promise.all([
    funnel ? runFunnel(f, funnel) : Promise.resolve(null),
    getIntentStats(f, keyConversion.name),
  ]);
  const top = topIntents(stats, TOP_INTENTS);

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {funnel && result ? (
        <Panel
          title={
            <span className="flex min-w-0 gap-1">
              <span className="shrink-0">Funnel</span>
              <span className="truncate font-normal text-text-muted" title={funnel.name}>
                · {funnel.name}
              </span>
            </span>
          }
          action={
            <Link href={`${base}/funnels/${encodeURIComponent(funnel.id)}`} className={LINK}>
              See funnel →
            </Link>
          }
        >
          <div className="px-2 py-1.5">
            <FunnelBars dense steps={result.steps.map((s) => ({ label: s.label, count: s.count }))} />
          </div>
        </Panel>
      ) : (
        <Panel title="Funnel">
          <p className="px-4 py-3 text-[13px] text-text-muted">
            No default funnel yet.{" "}
            <Link href={`${base}/funnels`} className={cn(LINK, "text-accent hover:text-accent hover:underline")}>
              Set a default funnel
            </Link>
          </p>
        </Panel>
      )}

      <Panel
        title={
          <span className="flex items-center">
            Top intents
            <InferredBadge />
          </span>
        }
        action={
          <Link href={`${base}/intents`} className={LINK}>
            All intents →
          </Link>
        }
      >
        {top.length === 0 ? (
          <p className="px-4 py-3 text-[13px] text-text-muted">Intents appear here as sessions are labelled.</p>
        ) : (
          <ul className="flex flex-col p-1.5">
            {top.map((s) => (
              <li key={s.id}>
                <div className="flex h-7 items-center justify-between gap-3 rounded-md px-2.5 text-[13px] hover:bg-panel-hover">
                  <span className="truncate text-text">{s.label}</span>
                  <span className="flex shrink-0 items-baseline gap-3 tabular-nums">
                    <span className="text-xs text-text-muted">{s.change}</span>
                    <span className="text-text-muted">{formatCount(s.sessions)}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function StripSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex h-[66px] flex-col justify-between rounded-lg border border-border bg-panel px-3 pt-2.5 pb-2.5">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-5 w-24" />
        </div>
      ))}
    </div>
  );
}

function SideSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      {[4, 6].map((rows) => (
        <div key={rows} className="rounded-lg border border-border bg-panel">
          <div className="border-b border-border px-4 py-3">
            <Skeleton className="h-3.5 w-32" />
          </div>
          <div className="flex flex-col gap-3 p-4">
            {Array.from({ length: rows }, (_, i) => (
              <Skeleton key={i} className="h-3.5" style={{ width: `${90 - i * 10}%` }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function BriefingSkeleton() {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-5 w-28 rounded-full" />
      </div>
      <StripSkeleton />
      <div className={GRID}>
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3.5">
          <Skeleton className="h-6 w-4/5" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex gap-3 border-t border-border pt-3">
              <Skeleton className="h-3 w-28" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-3/5" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            </div>
          ))}
        </div>
        <SideSkeleton />
      </div>
    </div>
  );
}
