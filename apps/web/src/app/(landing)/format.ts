/** 47 → "+47%", -12 → "−12%", 0 → "0%". */
export function signedPercent(n: number): string {
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}%`;
}
