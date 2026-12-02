import { type Delta, formatDelta, formatNumber, formatPercent } from "@/lib/format";
import type { Overview } from "@/server/analytics/overview";

export type KeyNumberVM = {
  id: "sessions" | "users" | "conversion" | "failure";
  label: string;
  value: number | null;
  format: "count" | "percent";
  delta: Delta | null;
  series: number[];
  hint: string | null;
  href: string;
  setup?: true;
};

type DailyCount = { day: string; count: number }[];

const humanise = (name: string) => {
  const s = name.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const sum = (d: DailyCount) => d.reduce((n, x) => n + x.count, 0);
const href = (base: string, path: string, extra = "") => `${base}${path}?days=7${extra}`;

export function keyNumbers(input: {
  current: Overview;
  previous: Overview;
  conversion: { name: string; current: DailyCount; previous: DailyCount } | null;
  base: string;
}): KeyNumberVM[] {
  const { current, previous, conversion, base } = input;
  const count = (id: "sessions" | "users", label: string, path: string): KeyNumberVM => ({
    id,
    label,
    value: current[id],
    format: "count",
    delta: formatDelta(current[id], previous[id], { kind: "count", higherIsBetter: true }),
    series: current.daily.map((d) => d[id]),
    hint: `Prior week ${formatNumber(previous[id])}`,
    href: href(base, path),
  });

  const conversionTile: KeyNumberVM = conversion
    ? (() => {
        const value = sum(conversion.current);
        const prior = sum(conversion.previous);
        return {
          id: "conversion",
          label: humanise(conversion.name),
          value,
          format: "count",
          delta: formatDelta(value, prior, { kind: "count", higherIsBetter: true }),
          series: conversion.current.map((d) => d.count),
          hint: `Prior week ${formatNumber(prior)}`,
          href: href(base, "/conversions"),
        };
      })()
    : {
        id: "conversion",
        label: "Key conversion",
        value: null,
        format: "count",
        delta: null,
        series: [],
        hint: null,
        href: `${base}/setup`,
        setup: true,
      };

  return [
    count("sessions", "Sessions", "/sessions"),
    count("users", "Users", "/users"),
    conversionTile,
    {
      id: "failure",
      label: "Failure rate",
      value: current.failureRate,
      format: "percent",
      delta: formatDelta(current.failureRate, previous.failureRate, { kind: "rate", higherIsBetter: false }),
      series: current.daily.map((d) => (d.sessions > 0 ? d.failed / d.sessions : 0)),
      hint: previous.failureRate === null ? null : `Prior week ${formatPercent(previous.failureRate)}`,
      href: href(base, "/sessions", "&flag=any"),
    },
  ];
}
