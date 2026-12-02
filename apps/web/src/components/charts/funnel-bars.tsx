"use client";

import Link from "next/link";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { seriesColor } from "./palette";

export type FunnelStep = { label: string; count: number; href?: string };

const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "–");

/**
 * Horizontal funnel: bar width is the share of step 1. The detail ("N% of step 1",
 * "M% of previous step") shows on hover and on keyboard focus, and is always in the
 * accessible name, so it never depends on the pointer. `dense` puts label, bar and count on one
 * row and shows the detail in a tooltip (hover and focus) instead of a line under the bar.
 */
export function FunnelBars({ steps, dense = false }: { steps: FunnelStep[]; dense?: boolean }) {
  const first = steps[0]?.count ?? 0;
  return (
    <ul className={cn("flex flex-col", !dense && "gap-1")}>
      {steps.map((s, i) => {
        const ofFirst = pct(s.count, first);
        const ofPrev = i === 0 ? null : pct(s.count, steps[i - 1].count);
        const detail = `${ofFirst} of step 1${ofPrev ? `, ${ofPrev} of previous step` : ""}`;
        const width = first > 0 ? Math.max((s.count / first) * 100, s.count > 0 ? 1 : 0) : 0;
        const row = dense ? (
          <div className="grid grid-cols-[minmax(0,120px)_1fr_auto] items-center gap-3 text-[13px]">
            <span className="truncate text-text-muted">{s.label}</span>
            <div className="h-2 rounded-sm bg-border">
              <div className="h-2 rounded-sm" style={{ width: `${width}%`, background: seriesColor(0) }} />
            </div>
            <span className="min-w-12 text-right tabular-nums text-text">{formatNumber(s.count)}</span>
          </div>
        ) : (
          <>
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="truncate text-text">{s.label}</span>
              <span className="font-medium tabular-nums text-text">{formatNumber(s.count)}</span>
            </div>
            <div className="mt-1 h-2 rounded-sm bg-border">
              <div className="h-2 rounded-sm" style={{ width: `${width}%`, background: seriesColor(0) }} />
            </div>
            <div
              className="mt-1 flex gap-3 text-xs tabular-nums text-text-muted invisible group-hover:visible group-focus-within:visible"
              aria-hidden
            >
              <span>{ofFirst} of step 1</span>
              {ofPrev && <span>{ofPrev} of previous step</span>}
            </div>
          </>
        );
        const cls =
          "group block rounded-md px-2 py-1.5 outline-offset-0 focus-visible:outline-2 focus-visible:outline-accent hover:bg-panel-hover focus-visible:bg-panel-hover";
        const label = `${s.label}: ${formatNumber(s.count)}, ${detail}`;
        const item = s.href ? (
          <Link href={s.href} className={cls} aria-label={label}>
            {row}
          </Link>
        ) : (
          <div tabIndex={0} role="group" className={cls} aria-label={label}>
            {row}
          </div>
        );
        return (
          <li key={`${i}-${s.label}`}>
            {dense ? (
              <Tooltip>
                <TooltipTrigger asChild>{item}</TooltipTrigger>
                <TooltipContent side="top" align="end" className="tabular-nums">
                  {detail}
                </TooltipContent>
              </Tooltip>
            ) : (
              item
            )}
          </li>
        );
      })}
    </ul>
  );
}
