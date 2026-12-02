"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { toastFor } from "@/lib/toast-for";
import { cn } from "@/lib/utils";
import type { FunnelDef, FunnelStep } from "@/server/analytics/funnels";
import { createFunnelAction, deleteFunnelAction, updateFunnelAction } from "./actions";
import { clampWindowDays, MAX_WINDOW_DAYS, MIN_WINDOW_DAYS } from "./window-days";

const MAX_STEPS = 8;
const MIN_STEPS = 2;

export type StepOptions = { tools: string[]; widgets: { widgetId: string; action: string }[]; tracks: string[] };
type Kind = FunnelStep["kind"];

const KINDS: { value: Kind; label: string }[] = [
  { value: "tool", label: "Tool call" },
  { value: "widget", label: "Widget action" },
  { value: "track", label: "Conversion event" },
];

/** Select value <-> step. Widget values join id and action with a NUL, which neither can contain in practice. */
const SEP = "\u0000";
const encode = (s: FunnelStep) =>
  s.kind === "tool" ? s.tool : s.kind === "widget" ? `${s.widgetId}${SEP}${s.action}` : s.name;
function decode(kind: Kind, v: string): FunnelStep | null {
  if (!v) return null;
  if (kind === "tool") return { kind, tool: v };
  if (kind === "track") return { kind, name: v };
  const [widgetId, action] = v.split(SEP);
  return { kind, widgetId, action: action ?? "" };
}

type Row = { kind: Kind; value: string };

type ActionResult = Awaited<ReturnType<typeof createFunnelAction>>;

/** Thin adapter from the action's result shape to what `toastFor` takes; keeps today's messages. */
function outcome(r: ActionResult): Parameters<typeof toastFor>[0] {
  if (r.ok) return r;
  return { ok: false, error: r.error === "invalid" ? r.message : r.error === "read-only" ? "This project is read-only." : "Funnel not found." };
}

function choices(kind: Kind, options: StepOptions, current: string): { value: string; label: string }[] {
  const list =
    kind === "tool"
      ? options.tools.map((t) => ({ value: t, label: t }))
      : kind === "widget"
        ? options.widgets.map((w) => ({ value: `${w.widgetId}${SEP}${w.action}`, label: `${w.widgetId}: ${w.action}` }))
        : options.tracks.map((t) => ({ value: t, label: t }));
  // Keep a saved step selectable even if it wasn't seen in the last 90 days.
  if (current && !list.some((c) => c.value === current)) {
    list.unshift({ value: current, label: `${current.replace(SEP, ": ")} (not seen recently)` });
  }
  return list;
}

export function FunnelBuilder({
  projectId,
  options,
  funnel,
}: {
  projectId: string;
  options: StepOptions;
  funnel?: FunnelDef & { id: string };
}) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState(funnel?.name ?? "");
  const [windowKind, setWindowKind] = useState<FunnelDef["windowKind"]>(funnel?.windowKind ?? "session");
  // The last valid day count (always 1–30), and the field's text, which may be empty while typing.
  const [windowDays, setWindowDays] = useState(funnel?.windowDays ?? 7);
  const [windowDaysText, setWindowDaysText] = useState(String(windowDays));
  const commitWindowDays = () => {
    const days = clampWindowDays(windowDaysText, windowDays);
    setWindowDays(days);
    setWindowDaysText(String(days));
    return days;
  };
  const [rows, setRows] = useState<Row[]>(
    funnel?.steps.map((s) => ({ kind: s.kind, value: encode(s) })) ?? [
      { kind: "tool", value: "" },
      { kind: "tool", value: "" },
    ],
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const base = `/p/${encodeURIComponent(projectId)}/funnels`;

  const update = (i: number, row: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...row } : r)));
  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const next = [...rs];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const steps = rows.map((r) => decode(r.kind, r.value));
    if (steps.some((s) => s === null)) {
      setError("Choose a value for every step.");
      return;
    }
    // A session funnel ignores the day count but still sends a valid one.
    const def = { name, windowKind, windowDays: windowKind === "user" ? commitWindowDays() : windowDays, steps };
    startTransition(async () => {
      const r = funnel
        ? await updateFunnelAction(projectId, funnel.id, def)
        : await createFunnelAction(projectId, def);
      const t = toastFor(outcome(r), funnel ? "Funnel saved." : "Funnel created.");
      if (t.kind === "error") {
        setError(t.text);
        return;
      }
      toast.success(t.text);
      if (funnel) router.refresh();
      else if (r.ok) router.push(`${base}/${r.id}`);
    });
  }

  function remove() {
    if (!funnel || !window.confirm(`Delete the funnel "${funnel.name}"?`)) return;
    startTransition(async () => {
      const r = await deleteFunnelAction(projectId, funnel.id);
      const t = toastFor(outcome(r), "Funnel deleted.");
      if (t.kind === "success") {
        toast.success(t.text);
        router.push(base);
      } else setError(t.text);
    });
  }

  const input =
    "h-8 rounded-md border border-border bg-bg px-2 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";
  const legend = "text-[13px] font-medium text-text";

  return (
    <Panel title={funnel ? "Edit funnel" : "New funnel"}>
      <form onSubmit={submit} className="space-y-4 p-4 text-[13px]" aria-label={funnel ? "Edit funnel" : "New funnel"}>
        <div>
          <label htmlFor={`${id}-name`} className={cn("block", legend)}>
            Name
          </label>
          <input
            id={`${id}-name`}
            className={`${input} mt-1 w-full max-w-md`}
            value={name}
            maxLength={80}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <fieldset>
          <legend className={legend}>Window</legend>
          <div className="mt-1 flex flex-wrap items-center gap-x-6 gap-y-2 text-text">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                className="accent-accent"
                name={`${id}-window`}
                checked={windowKind === "session"}
                onChange={() => setWindowKind("session")}
              />
              Within one session
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                className="accent-accent"
                name={`${id}-window`}
                checked={windowKind === "user"}
                onChange={() => setWindowKind("user")}
              />
              Same identified user within
              <input
                type="number"
                aria-label="Days"
                className={`${input} w-16 tabular-nums`}
                min={MIN_WINDOW_DAYS}
                max={MAX_WINDOW_DAYS}
                value={windowDaysText}
                disabled={windowKind !== "user"}
                onChange={(e) => setWindowDaysText(e.target.value)}
                onBlur={commitWindowDays}
              />
              days
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend className={legend}>Steps (in order)</legend>
          <ol className="mt-1 space-y-2">
            {rows.map((r, i) => {
              const opts = choices(r.kind, options, r.value);
              return (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <span className="w-6 text-right tabular-nums text-text-muted">{i + 1}.</span>
                  <select
                    aria-label={`Step ${i + 1} kind`}
                    className={input}
                    value={r.kind}
                    onChange={(e) => update(i, { kind: e.target.value as Kind, value: "" })}
                  >
                    {KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`Step ${i + 1} value`}
                    className={`${input} min-w-48`}
                    value={r.value}
                    disabled={opts.length === 0}
                    onChange={(e) => update(i, { value: e.target.value })}
                  >
                    <option value="">{opts.length === 0 ? "None seen in the last 90 days" : "Choose…"}</option>
                    {opts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <Button type="button" variant="outline" size="sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move step ${i + 1} up`}>
                    ↑
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={i === rows.length - 1}
                    onClick={() => move(i, 1)}
                    aria-label={`Move step ${i + 1} down`}
                  >
                    ↓
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={rows.length <= MIN_STEPS}
                    onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                    aria-label={`Remove step ${i + 1}`}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
          </ol>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={rows.length >= MAX_STEPS}
            onClick={() => setRows((rs) => [...rs, { kind: "tool", value: "" }])}
          >
            Add step
          </Button>
          <p className="mt-1 text-xs text-text-muted">2 to 8 steps. Choices are names seen in this project in the last 90 days.</p>
        </fieldset>

        {error && (
          <p role="alert" className="text-bad">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : funnel ? "Save changes" : "Create funnel"}
          </Button>
          {funnel && (
            <Button type="button" variant="ghost" disabled={pending} onClick={remove} className="text-bad hover:text-bad">
              Delete funnel
            </Button>
          )}
        </div>
      </form>
    </Panel>
  );
}
