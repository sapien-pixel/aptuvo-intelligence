"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/copy-button";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { createProjectAction, type CreateProjectState } from "./actions";

const initial: CreateProjectState = { status: "idle" };

export function NewProjectForm() {
  const [state, action, pending] = useActionState(createProjectAction, initial);

  const toasted = useRef<CreateProjectState | null>(null);

  useEffect(() => {
    // StrictMode runs effects twice; toast each action result once.
    if (state.status === "idle" || toasted.current === state) return;
    toasted.current = state;
    if (state.status === "created") toast.success(`Created ${state.name}`);
    else toast.error(state.message);
  }, [state]);

  return (
    <div className="flex flex-col gap-2.5">
      <Panel title="New project">
        <form action={action} className="flex flex-wrap items-end gap-3 px-4 py-3">
          <label className="text-xs font-medium text-text-muted">
            Project name
            <input
              name="name"
              required
              maxLength={80}
              className="mt-1 block h-8 w-72 max-w-full rounded-md border border-border bg-bg px-3 text-[13px] font-normal text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </label>
          <Button type="submit" disabled={pending}>
            New project
          </Button>
        </form>
      </Panel>
      {state.status === "error" && (
        <p role="alert" className="text-xs text-bad">
          {state.message}
        </p>
      )}
      {state.status === "created" && (
        <div role="status" className="rounded-lg border border-good/40 bg-panel p-4 text-[13px]">
          <p className="font-medium">Created {state.name}</p>
          <p className="mt-2 text-text-muted">Copy this key now — you won&apos;t see it again.</p>
          <code className="mt-2 block break-all rounded-md border border-border bg-bg p-2 font-mono text-xs">{state.key}</code>
          <div className="mt-3 flex items-center gap-3">
            <CopyButton text={state.key} label="Copy key" what="key" />
            <Link
              href={`/p/${encodeURIComponent(state.projectId)}/sessions`}
              className="rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
            >
              Go to {state.name} sessions
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
