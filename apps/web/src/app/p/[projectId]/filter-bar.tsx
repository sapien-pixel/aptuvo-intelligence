import type { ClientKind } from "@tributary/schema";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { SessionExtras } from "@/server/analytics/filters";

type Client = ClientKind | "all";

const RANGES = [7, 30, 90] as const;
const CLIENTS: { value: Client; label: string }[] = [
  { value: "all", label: "All clients" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude", label: "Claude" },
  { value: "other", label: "Other" },
];

/** Query string for the global filter params; links stay on the current page. */
export function filterQuery(
  f: { days: number; client: Client; synthetic: boolean; intent?: string } & SessionExtras,
): string {
  const q = new URLSearchParams({ days: String(f.days), client: f.client, synthetic: f.synthetic ? "1" : "0" });
  if (f.intent) q.set("intent", f.intent);
  if (f.flag) q.set("flag", f.flag);
  if (f.actor) q.set("actor", f.actor);
  if (f.tool) q.set("tool", f.tool);
  if (f.anon) q.set("anon", "1");
  return q.toString();
}

const FLAGS: { key: string; value: SessionExtras["flag"]; label: string }[] = [
  { key: "all", value: undefined, label: "All sessions" },
  { key: "any", value: "any", label: "Any flag" },
  { key: "unknown_tool", value: "unknown_tool", label: "Unknown tool" },
  { key: "fabricated", value: "fabricated", label: "Suspected made-up ID" },
];

type FilterState = { days: 7 | 30 | 90; client: Client; synthetic: boolean; intent?: string } & SessionExtras;

/** Every filter link, each changing one global param and keeping the rest (incl. page-specific ones). */
export function filterHrefs(f: FilterState): {
  range: Record<7 | 30 | 90, string>;
  client: Record<Client, string>;
  synthetic: string;
  flag: Record<string, string>;
} {
  const href = (o: Partial<FilterState>) => `?${filterQuery({ ...f, ...o })}`;
  return {
    range: { 7: href({ days: 7 }), 30: href({ days: 30 }), 90: href({ days: 90 }) },
    client: Object.fromEntries(CLIENTS.map((c) => [c.value, href({ client: c.value })])) as Record<Client, string>,
    synthetic: href({ synthetic: !f.synthetic }),
    flag: Object.fromEntries(FLAGS.map((fl) => [fl.key, href({ flag: fl.value })])),
  };
}

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-accent";

function Segmented({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <nav aria-label={label} className="inline-flex rounded-md border border-border bg-panel p-0.5">
      {children}
    </nav>
  );
}

function Segment({
  href,
  current,
  label,
  children,
}: {
  href: string;
  current: boolean;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={current ? "true" : undefined}
      className={cn(
        "rounded px-2.5 py-1 text-xs font-medium",
        FOCUS,
        current ? "bg-panel-hover text-text" : "text-text-muted hover:text-text",
      )}
    >
      {children}
    </Link>
  );
}

const SELECT = cn("h-7 rounded-md border border-border bg-panel px-2 text-xs text-text", FOCUS);
const APPLY = cn("h-7 rounded-md border border-border px-2 text-xs font-medium text-text-muted hover:bg-panel-hover hover:text-text", FOCUS);

/** A native select in a GET form that carries every other filter param as hidden inputs. */
function SelectForm({
  id,
  label,
  name,
  value,
  hidden,
  children,
}: {
  id: string;
  label: string;
  name: string;
  value: string;
  hidden: string;
  children: React.ReactNode;
}) {
  return (
    <form method="get" className="flex items-center gap-1.5">
      {[...new URLSearchParams(hidden)].map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label htmlFor={id} className="text-xs text-text-muted">
        {label}
      </label>
      <select id={id} name={name} defaultValue={value} className={SELECT}>
        {children}
      </select>
      <button type="submit" className={APPLY}>
        Apply
      </button>
    </form>
  );
}

/** Global filters (range, client, synthetic). Each control changes one param and keeps the others. */
export function FilterBar({
  days,
  client,
  synthetic,
  extra = {},
  withFlag = false,
  intents,
  intent,
}: {
  days: 7 | 30 | 90;
  client: Client;
  synthetic: boolean;
  /** Page-specific params (flag, actor, tool, anon) that survive changing the global filters. */
  extra?: SessionExtras;
  /** Show the flag filter (Sessions page). */
  withFlag?: boolean;
  /** Active intents for the Intent select (Sessions, Funnels, Conversions); omit to hide it. */
  intents?: { id: string; label: string }[];
  /** The selected intent id, if any. */
  intent?: string;
}) {
  const hrefs = filterHrefs({ days, client, synthetic, intent, ...extra });
  const { flag: _flag, ...withoutFlag } = extra;
  void _flag;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Segmented label="Range">
        {RANGES.map((d) => (
          <Segment key={d} href={hrefs.range[d]} current={d === days} label={`Last ${d} days`}>
            {d}d
          </Segment>
        ))}
      </Segmented>
      <Segmented label="Client">
        {CLIENTS.map((c) => (
          <Segment key={c.value} href={hrefs.client[c.value]} current={c.value === client}>
            {c.label}
          </Segment>
        ))}
      </Segmented>
      {withFlag && (
        <SelectForm
          id="flag-filter"
          label="Flag"
          name="flag"
          value={extra.flag ?? ""}
          hidden={filterQuery({ days, client, synthetic, intent, ...withoutFlag })}
        >
          {FLAGS.map((fl) => (
            <option key={fl.key} value={fl.value ?? ""}>
              {fl.label}
            </option>
          ))}
        </SelectForm>
      )}
      {intents && (
        <SelectForm
          id="intent-filter"
          label="Intent"
          name="intent"
          value={intent ?? ""}
          hidden={filterQuery({ days, client, synthetic, ...extra })}
        >
          <option value="">All intents</option>
          {intents.map((i) => (
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
        </SelectForm>
      )}
      <Link
        href={hrefs.synthetic}
        aria-label={synthetic ? "Include synthetic: on" : "Include synthetic: off"}
        className={cn("inline-flex items-center gap-2 rounded-md px-1 py-1 text-xs text-text-muted hover:text-text", FOCUS)}
      >
        <span
          aria-hidden
          className={cn("relative h-4 w-7 rounded-full border border-border", synthetic ? "bg-accent" : "bg-panel-hover")}
        >
          <span
            className={cn("absolute top-0.5 size-3 rounded-full bg-text transition-all", synthetic ? "left-3.5" : "left-0.5")}
          />
        </span>
        Include synthetic
      </Link>
    </div>
  );
}
