"use client";

import type { ReactNode } from "react";
import { CartesianGrid, Legend, Tooltip, XAxis, YAxis } from "recharts";
import { formatNumber } from "@/lib/format";
import { ChartTooltip } from "./chart-tooltip";

export type Series = { key: string; label: string };

const TICK = { fontSize: 11, fill: "var(--text-muted)" };

/** Grid, axes, tooltip and (for 2+ series) legend shared by the cartesian charts. */
export function cartesianParts({
  xKey,
  series,
  xFormatter,
  tooltipLabel,
  cursor,
}: {
  xKey: string;
  series: Series[];
  xFormatter?: (v: string) => string;
  /** Overrides xFormatter for the tooltip heading (e.g. to add a timezone note). */
  tooltipLabel?: (v: string) => string;
  cursor?: object;
}): ReactNode[] {
  return [
    <CartesianGrid key="grid" stroke="var(--border)" vertical={false} />,
    <XAxis
      key="x"
      dataKey={xKey}
      tick={TICK}
      tickFormatter={xFormatter}
      axisLine={false}
      tickLine={false}
      minTickGap={24}
      tickMargin={8}
    />,
    <YAxis
      key="y"
      allowDecimals={false}
      tick={TICK}
      tickFormatter={(v: number) => formatNumber(v)}
      axisLine={false}
      tickLine={false}
      width={44}
    />,
    <Tooltip key="tip" cursor={cursor} content={<ChartTooltip labelFormatter={tooltipLabel ?? xFormatter} />} />,
    ...(series.length >= 2
      ? [
          <Legend
            key="legend"
            iconType="square"
            iconSize={8}
            wrapperStyle={{ fontSize: 11, color: "var(--text-muted)" }}
          />,
        ]
      : []),
  ];
}
