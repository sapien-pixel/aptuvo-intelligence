"use client";

import { BarChart } from "@/components/charts/bar-chart";
import { LineChart } from "@/components/charts/line-chart";

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function DailyChart({ data }: { data: { day: string; sessions: number; users: number }[] }) {
  return (
    <LineChart
      data={data}
      xKey="day"
      height={200}
      xFormatter={shortDay}
      tooltipLabel={(d) => `${shortDay(d)} (UTC)`}
      series={[
        { key: "sessions", label: "Sessions" },
        { key: "users", label: "Users" },
      ]}
    />
  );
}

export function ClientChart({ data }: { data: { label: string; sessions: number }[] }) {
  return <BarChart height={200} data={data} xKey="label" series={[{ key: "sessions", label: "Sessions" }]} />;
}
