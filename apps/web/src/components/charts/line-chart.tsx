"use client";

import { Line, LineChart as RLineChart, ResponsiveContainer } from "recharts";
import { cartesianParts, type Series } from "./chart-parts";
import { seriesColor } from "./palette";

export function LineChart({
  data,
  xKey,
  series,
  height = 260,
  xFormatter,
  tooltipLabel,
}: {
  data: Record<string, string | number>[];
  xKey: string;
  series: Series[];
  height?: number;
  xFormatter?: (v: string) => string;
  tooltipLabel?: (v: string) => string;
}) {
  const single = series.length === 1;
  const last = data.length - 1;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <RLineChart data={data} margin={{ top: 8, right: single ? 56 : 8, bottom: 0, left: 0 }}>
        {cartesianParts({ xKey, series, xFormatter, tooltipLabel, cursor: { stroke: "var(--border)" } })}
        {series.map((s, i) => (
          <Line
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.label}
            stroke={seriesColor(i)}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }}
            isAnimationActive={false}
            label={
              single
                ? ({ x, y, index }: { x?: number | string; y?: number | string; index?: number }) =>
                    index === last && typeof x === "number" && typeof y === "number" ? (
                      <text key="direct-label" x={x + 8} y={y} dy={4} fontSize={11} fill="var(--text-muted)">
                        {s.label}
                      </text>
                    ) : (
                      <g key={`l${index}`} />
                    )
                : false
            }
          />
        ))}
      </RLineChart>
    </ResponsiveContainer>
  );
}
