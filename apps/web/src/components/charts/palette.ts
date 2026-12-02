/** CSS colour for the i-th series. Wraps after five; slot order is fixed (never ranked). */
export function seriesColor(i: number): string {
  return `var(--chart-${(i % 5) + 1})`;
}
