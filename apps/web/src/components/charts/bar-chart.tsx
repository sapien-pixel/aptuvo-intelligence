"use client";

import { Bar, BarChart as RBarChart, LabelList, ResponsiveContainer } from "recharts";
import { formatNumber } from "@/lib/format";
import { cartesianParts, type Series } from "./chart-parts";
import { seriesColor } from "./palette";

export function BarChart({
  data,
  xKey,
  series,
  stacked = false,
  height = 260,
  xFormatter,
  tooltipLabel,
}: {
  data: Record<string, string | number>[];
  xKey: string;
  series: Series[];
  stacked?: boolean;
  height?: number;
  xFormatter?: (v: string) => string;
  tooltipLabel?: (v: string) => string;
}) {
  const single = series.length === 1;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <RBarChart data={data} margin={{ top: 16, right: 8, bottom: 0, left: 0 }}>
        {cartesianParts({ xKey, series, xFormatter, tooltipLabel, cursor: { fill: "var(--panel-hover)" } })}
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            name={s.label}
            fill={seriesColor(i)}
            stackId={stacked ? "stack" : undefined}
            // 2px surface gap between stacked fills; round only the data end
            stroke={stacked ? "var(--panel)" : undefined}
            strokeWidth={stacked ? 2 : 0}
            radius={stacked ? 0 : [4, 4, 0, 0]}
            maxBarSize={48}
            isAnimationActive={false}
          >
            {single && data.length <= 12 && (
              <LabelList
                dataKey={s.key}
                position="top"
                formatter={(v: unknown) => formatNumber(Number(v))}
                style={{ fontSize: 11, fill: "var(--text-muted)" }}
              />
            )}
          </Bar>
        ))}
      </RBarChart>
    </ResponsiveContainer>
  );
}
