"use client";

import { formatNumber } from "@/lib/format";

type Entry = { name?: string | number; value?: unknown; color?: string; dataKey?: string | number };

/** Shared recharts tooltip content: panel surface, 12px, tabular numbers. */
export function ChartTooltip({
  active,
  payload,
  label,
  labelFormatter,
}: {
  active?: boolean;
  payload?: readonly Entry[];
  label?: string | number;
  labelFormatter?: (label: string) => string;
}) {
  if (!active || !payload?.length) return null;
  const title = label === undefined ? "" : labelFormatter ? labelFormatter(String(label)) : String(label);
  return (
    <div className="rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs tabular-nums text-text shadow-md">
      {title && <div className="mb-1 text-text-muted">{title}</div>}
      {payload.map((p) => (
        <div key={String(p.dataKey ?? p.name)} className="flex items-center gap-2">
          <span aria-hidden className="size-2 rounded-sm" style={{ background: p.color }} />
          <span className="text-text-muted">{p.name}</span>
          <span className="ml-auto pl-3 font-medium">
            {typeof p.value === "number" ? formatNumber(p.value) : String(p.value ?? "")}
          </span>
        </div>
      ))}
    </div>
  );
}
