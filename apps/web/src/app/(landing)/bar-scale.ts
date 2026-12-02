/** Bar widths in percent, scaled so the largest value is 100%. All zeros (or nothing) give 0. */
export function barWidths(values: number[]): number[] {
  const top = Math.max(0, ...values);
  return values.map((v) => (top > 0 ? Math.round((Math.max(0, v) / top) * 1000) / 10 : 0));
}
