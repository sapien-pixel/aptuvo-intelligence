"use client";

import NumberFlow from "@number-flow/react";
import Link from "next/link";
import { Sparkline } from "@/components/sparkline";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Delta, formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

const DELTA_TONE = { good: "text-good", bad: "text-bad", neutral: "text-text-muted" } as const;
const SPARK_TONE = { good: "good", bad: "bad", neutral: "accent" } as const;

export function KeyNumber({
  label,
  value,
  format,
  delta,
  series,
  hint,
  href,
  emptyText,
}: {
  label: string;
  value: number | null;
  format: "count" | "percent" | "duration";
  delta: Delta | null;
  series?: number[];
  hint?: string;
  href?: string;
  /** Shown instead of "–" when there is no value, e.g. "Set a key conversion →". */
  emptyText?: string;
}) {
  const labelEl = <span className="block text-[11px] font-medium leading-4 tracking-[0.02em] text-text-muted">{label}</span>;
  const body = (
    <div className="flex items-end justify-between gap-3">
      <div className="flex min-w-0 items-baseline gap-1.5">
        {value === null && emptyText ? (
          <span className="text-[13px] font-medium leading-7 text-accent">{emptyText}</span>
        ) : (
          <span className="text-[19px] font-semibold leading-7 tabular-nums text-text">
            <Value value={value} format={format} />
          </span>
        )}
        {delta && <span className={cn("text-xs tabular-nums", DELTA_TONE[delta.tone])}>{delta.text}</span>}
      </div>
      {series && series.length > 0 && <Sparkline values={series} tone={delta ? SPARK_TONE[delta.tone] : "accent"} />}
    </div>
  );

  const head = hint ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="relative z-10 block w-fit cursor-help rounded-sm text-left leading-4 outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {labelEl}
        </button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  ) : (
    labelEl
  );

  return (
    <div
      className={cn(
        "relative flex flex-col gap-0.5 rounded-lg border border-border bg-panel px-3 pt-2.5 pb-2",
        href && "transition-colors hover:bg-panel-hover",
      )}
    >
      {head}
      {href ? (
        <Link
          href={href}
          className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-accent"
        >
          {body}
        </Link>
      ) : (
        body
      )}
    </div>
  );
}

function Value({ value, format }: { value: number | null; format: "count" | "percent" | "duration" }) {
  if (value === null) return <>–</>;
  if (format === "duration") return <>{formatDuration(value)}</>;
  if (format === "percent") {
    return <NumberFlow locales="en-US" value={value} format={{ style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }} />;
  }
  return <NumberFlow locales="en-US" value={value} format={{ maximumFractionDigits: 0 }} />;
}
