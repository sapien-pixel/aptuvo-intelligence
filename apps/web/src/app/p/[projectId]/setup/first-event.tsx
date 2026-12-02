"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const POLL_MS = 3000;
const GIVE_UP_MS = 600_000;

type Status = { kind: "waiting" } | { kind: "received"; at: string } | { kind: "timeout" };

export function FirstEvent({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<Status>({ kind: "waiting" });

  useEffect(() => {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    async function poll() {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/first-event`, {
          cache: "no-store",
        });
        if (res.ok) {
          const { receivedAt } = (await res.json()) as { receivedAt: string | null };
          if (stopped) return;
          if (receivedAt) {
            setStatus({ kind: "received", at: receivedAt });
            return;
          }
        }
      } catch {
        // Transient network error: keep polling until the deadline.
      }
      if (stopped) return;
      if (Date.now() - started >= GIVE_UP_MS) {
        setStatus({ kind: "timeout" });
        return;
      }
      timer = setTimeout(poll, POLL_MS);
    }

    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [projectId]);

  return (
    <div aria-live="polite" className="flex items-center gap-2 px-4 py-3 text-[13px]">
      {status.kind === "waiting" && (
        <>
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-warn" aria-hidden />
          <p className="text-text-muted">Waiting for your first event…</p>
        </>
      )}
      {status.kind === "received" && (
        <>
          <span className="size-2 shrink-0 rounded-full bg-good" aria-hidden />
          <p>
            First event received at{" "}
            <span className="tabular-nums">{new Date(status.at).toISOString().slice(0, 16).replace("T", " ")} UTC</span> —{" "}
            <Link
              href={`/p/${encodeURIComponent(projectId)}/sessions`}
              className="rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
            >
              open Sessions →
            </Link>
          </p>
        </>
      )}
      {status.kind === "timeout" && (
        <>
          <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden />
          <p className="text-text-muted">Still nothing? Check the key and endpoint.</p>
        </>
      )}
    </div>
  );
}
