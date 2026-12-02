"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { toastFor } from "@/lib/toast-for";
import { setKeyConversionAction } from "./key-conversion-actions";

export function KeyConversionForm({
  projectId,
  names,
  current,
  auto,
}: {
  projectId: string;
  names: string[];
  current: string | null;
  auto: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const options = current && !names.includes(current) ? [current, ...names] : names;

  function change(value: string) {
    setError(null);
    startTransition(async () => {
      let t: ReturnType<typeof toastFor>;
      try {
        const r = await setKeyConversionAction(projectId, value === "" ? null : value);
        t = toastFor(
          r.ok
            ? r
            : { ok: false, error: r.error === "invalid" ? "That event hasn't been sent recently." : "This project is read-only." },
          "Key conversion saved",
        );
      } catch (e) {
        t = toastFor({ ok: false, error: e instanceof Error ? e.message : "Could not save" }, "Key conversion saved");
      }
      if (t.kind === "success") toast.success(t.text);
      else {
        setError(t.text);
        toast.error(t.text);
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <label htmlFor="key-conversion" className="sr-only">
        Key conversion event
      </label>
      <select
        id="key-conversion"
        className="h-8 rounded-md border border-border bg-bg px-2 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        value={current ?? ""}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
      >
        <option value="">None</option>
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
      {auto && current && <span className="text-xs text-text-muted">(auto-picked)</span>}
      {error && (
        <p role="alert" className="w-full text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
