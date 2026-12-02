"use client";

import { ChevronRight, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { BarChart } from "@/components/charts/bar-chart";
import { Td, Tr } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatPercent } from "@/lib/format";
import { toastFor } from "@/lib/toast-for";
import { cn } from "@/lib/utils";
import type { IntentDetail, IntentStat } from "@/server/analytics/intents";
import { clientLabel } from "../sessions/view-model";
import { mergeIntentAction, renameIntentAction } from "./actions";

const READ_ONLY = "The sample project is read-only.";
const FIELD = "h-8 rounded-md border border-border bg-bg px-2 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";

const num = (n: number) => n.toLocaleString("en-US");
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function trendText(t: IntentStat["trend"]) {
  if (t === null) return "–";
  if (t === "new") return "new";
  return `${t >= 0 ? "+" : "−"}${Math.abs(t * 100).toFixed(0)}%`;
}

type ActionResult = Awaited<ReturnType<typeof renameIntentAction>>;

/** Thin adapter from the action's result shape to what `toastFor` takes. */
function outcome(r: ActionResult): Parameters<typeof toastFor>[0] {
  if (r.ok) return r;
  if (r.error === "invalid") return { ok: false, error: r.message };
  return { ok: false, error: r.error === "read-only" ? READ_ONLY : "Intent not found." };
}

type Props = {
  projectId: string;
  stat: IntentStat;
  detail: IntentDetail;
  /** This intent's share of all labelled sessions in the range, 0–1. */
  share: number;
  /** Bar length, 0–1: this intent's sessions relative to the busiest intent. */
  barFill: number;
  /** Other active intents this one can be merged into. */
  mergeTargets: { id: string; label: string }[];
  canWrite: boolean;
  showConverts: boolean;
  query: string;
};

export function IntentRow({ projectId, stat, detail, share, barFill, mergeTargets, canWrite, showConverts, query }: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"rename" | "merge" | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState(stat.label);
  const [description, setDescription] = useState(stat.description);
  const [target, setTarget] = useState(mergeTargets[0]?.id ?? "");
  const base = `/p/${encodeURIComponent(projectId)}`;
  const cols = 7 + (showConverts ? 1 : 0);

  function submit(run: () => Promise<ActionResult>, success: string) {
    setError(null);
    start(async () => {
      let t: ReturnType<typeof toastFor>;
      try {
        t = toastFor(outcome(await run()), success);
      } catch {
        t = { kind: "error", text: "Could not save" };
      }
      if (t.kind === "success") {
        toast.success(t.text);
        setMode(null);
      } else {
        setError(t.text);
        toast.error(t.text);
      }
    });
  }

  return (
    <tbody className="border-b border-border last:border-b-0">
      <Tr className="border-b-0 hover:bg-panel-hover">
        <Td className="max-w-0 min-w-48">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex w-full min-w-0 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-text-muted transition-transform", open && "rotate-90")} />
            <span className="min-w-0">
              <span className="block truncate font-medium">{stat.label}</span>
              {stat.description && <span className="block truncate text-xs text-text-muted">{stat.description}</span>}
            </span>
          </button>
        </Td>
        <Td align="right">{num(stat.sessions)}</Td>
        <Td className="w-44">
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-text-faint/30">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(barFill * 100, 2)}%` }} />
            </span>
            <span className="w-9 text-right text-xs text-text-muted">{(share * 100).toFixed(0)}%</span>
          </span>
        </Td>
        <Td align="right">{trendText(stat.trend)}</Td>
        <Td align="right">{formatPercent(stat.success)}</Td>
        <Td align="right">{formatPercent(stat.madeUpId)}</Td>
        {showConverts && <Td align="right">{formatPercent(stat.converts)}</Td>}
        <Td align="right" className="w-10 px-1">
          {canWrite ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7" aria-label={`Actions for ${stat.label}`}>
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-40">
                <DropdownMenuItem onSelect={() => {
                    setError(null);
                    setMode("rename");
                  }}>Rename</DropdownMenuItem>
                <DropdownMenuItem
                  disabled={mergeTargets.length === 0}
                  title={mergeTargets.length === 0 ? "No other active intent to merge into." : undefined}
                  onSelect={() => {
                    setError(null);
                    setMode("merge");
                  }}
                >
                  Merge into…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button variant="ghost" size="icon" className="size-7" disabled title={READ_ONLY} aria-label={`Actions for ${stat.label}`}>
              <MoreHorizontal aria-hidden />
            </Button>
          )}
        </Td>
      </Tr>

      {open && (
        <tr className="border-t border-border bg-bg">
          <td colSpan={cols} className="p-0">
            <div className="grid gap-6 p-4 md:grid-cols-3">
              <div>
                <p className="mb-2 text-xs font-medium text-text-muted">Sessions per day (UTC)</p>
                <BarChart
                  data={detail.daily}
                  xKey="day"
                  height={140}
                  xFormatter={shortDay}
                  tooltipLabel={(d) => `${shortDay(d)} (UTC)`}
                  series={[{ key: "sessions", label: "Sessions" }]}
                />
              </div>
              <div>
                <p className="mb-2 text-xs font-medium text-text-muted">By client</p>
                <ul className="space-y-1 text-[13px]">
                  {detail.byClient.map((c) => (
                    <li key={c.client} className="flex justify-between">
                      <span>{clientLabel(c.client)}</span>
                      <span className="tabular-nums">{num(c.sessions)}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="mb-2 text-xs font-medium text-text-muted">Recent examples</p>
                <ul className="space-y-1 text-[13px]">
                  {detail.examples.map((e) => (
                    <li key={e.sessionId}>
                      <Link
                        href={`${base}/sessions/${e.sessionId}?${query}`}
                        className="rounded-sm text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {e.goal || "(no goal)"}
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link
                  href={`${base}/sessions?intent=${encodeURIComponent(stat.intentId)}&${query}`}
                  className="mt-2 inline-block rounded-sm text-[13px] text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                >
                  See all
                </Link>
              </div>
            </div>
          </td>
        </tr>
      )}

      {canWrite && (
        <Dialog open={mode !== null} onOpenChange={(o) => !o && setMode(null)}>
          <DialogContent className="max-w-md p-4">
            <form
              className="flex flex-col gap-3 text-[13px]"
              onSubmit={(e) => {
                e.preventDefault();
                if (mode === "rename") submit(() => renameIntentAction(projectId, stat.intentId, label, description), "Intent renamed");
                else submit(() => mergeIntentAction(projectId, stat.intentId, target), "Intents merged");
              }}
            >
              <DialogTitle className="text-[15px] font-semibold">
                {mode === "rename" ? "Rename intent" : `Merge “${stat.label}” into`}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {mode === "rename" ? "Change the name and description." : "Choose the intent to merge into."}
              </DialogDescription>
              {mode === "rename" ? (
                <>
                  <label className="flex flex-col gap-1">
                    Name
                    <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} required className={FIELD} />
                  </label>
                  <label className="flex flex-col gap-1">
                    Description
                    <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={160} className={FIELD} />
                  </label>
                </>
              ) : (
                <label className="flex flex-col gap-1">
                  Target intent
                  <select value={target} onChange={(e) => setTarget(e.target.value)} className={FIELD}>
                    {mergeTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {error && (
                <p role="alert" className="text-xs text-bad">
                  {error}
                </p>
              )}
              <div className="mt-1 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setMode(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {mode === "rename" ? "Save" : "Merge"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </tbody>
  );
}
