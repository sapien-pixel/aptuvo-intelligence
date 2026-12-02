const STROKE = { accent: "var(--accent)", good: "var(--good)", bad: "var(--bad)", warn: "var(--warn)" } as const;

/** A tiny trend line with no axes. Flat at mid-height when there is nothing to compare. */
export function Sparkline({
  values,
  tone = "accent",
  width = 56,
  height = 20,
}: {
  values: number[];
  tone?: keyof typeof STROKE;
  width?: number;
  height?: number;
}) {
  const pad = 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const flat = values.length < 2 || max === min;
  const y = (v: number) => (flat ? height / 2 : pad + (1 - (v - min) / (max - min)) * (height - 2 * pad));
  const points = flat
    ? `${pad},${height / 2} ${width - pad},${height / 2}`
    : values.map((v, i) => `${pad + (i / (values.length - 1)) * (width - 2 * pad)},${y(v)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="shrink-0">
      <polyline
        points={points}
        fill="none"
        stroke={STROKE[tone]}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
