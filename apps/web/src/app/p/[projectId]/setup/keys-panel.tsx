"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Table, Td, Th, Tr } from "@/components/data-table";
import { Chip } from "@/components/chip";
import { Button } from "@/components/ui/button";
import { toastFor } from "@/lib/toast-for";
import type { KeyKind, KeySummary } from "@/server/keys";
import { CopyButton } from "@/components/copy-button";
import { createKeyAction, revokeKeyAction } from "./keys-actions";

const fmt = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC";

function show(t: ReturnType<typeof toastFor>) {
  if (t.kind === "success") toast.success(t.text);
  else toast.error(t.text);
}

export function KeysPanel({
  projectId,
  keys,
  canWrite,
}: {
  projectId: string;
  keys: KeySummary[];
  canWrite: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [newKey, setNewKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function create(kind: KeyKind) {
    setError(null);
    startTransition(async () => {
      try {
        setNewKey((await createKeyAction(projectId, kind)).key);
        show(toastFor({ ok: true }, "Key created"));
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not create key";
        setError(msg);
        show(toastFor({ ok: false, error: msg }, "Key created"));
      }
    });
  }

  function revoke(k: KeySummary) {
    if (!window.confirm(`Revoke key ${k.prefix}…? Apps using it will stop sending data.`)) return;
    setError(null);
    startTransition(async () => {
      try {
        await revokeKeyAction(projectId, k.id);
        show(toastFor({ ok: true }, "Key revoked"));
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not revoke key";
        setError(msg);
        show(toastFor({ ok: false, error: msg }, "Key revoked"));
      }
    });
  }

  return (
    <section aria-labelledby="keys-heading" className="flex flex-col gap-2.5">
      <h2 id="keys-heading" className="sr-only">
        API keys
      </h2>
      {newKey && (
        <div role="status" className="rounded-lg border border-good/40 bg-panel p-4 text-[13px]">
          <p className="font-medium">You won&apos;t see this key again</p>
          <code className="mt-2 block break-all rounded-md border border-border bg-bg p-2 font-mono text-xs">{newKey}</code>
          <div className="mt-2">
            <CopyButton text={newKey} label="Copy key" what="key" />
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      <KeySection
        title="Server keys (secret)"
        help="Keep this secret. Use it in your MCP server."
        kind="secret"
        keys={keys}
        canWrite={canWrite}
        pending={pending}
        onCreate={create}
        onRevoke={revoke}
      />
      <KeySection
        title="Browser keys (publishable)"
        help="Safe to include in your app's web UI. Can only record UI events."
        kind="publishable"
        keys={keys}
        canWrite={canWrite}
        pending={pending}
        onCreate={create}
        onRevoke={revoke}
      />
      <p className="text-xs text-text-muted">Revoked keys stop working within a minute.</p>
    </section>
  );
}

function KeySection({
  title,
  help,
  kind,
  keys,
  canWrite,
  pending,
  onCreate,
  onRevoke,
}: {
  title: string;
  help: string;
  kind: KeyKind;
  keys: KeySummary[];
  canWrite: boolean;
  pending: boolean;
  onCreate: (kind: KeyKind) => void;
  onRevoke: (k: KeySummary) => void;
}) {
  const rows = keys.filter((k) => k.kind === kind);
  return (
    <section aria-labelledby={`keys-${kind}`} className="rounded-lg border border-border bg-panel">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <div>
          <h3 id={`keys-${kind}`} className="text-[13px] font-medium">
            {title}
          </h3>
          <p className="mt-0.5 text-xs text-text-muted">{help}</p>
        </div>
        {canWrite && (
          <Button type="button" size="sm" disabled={pending} onClick={() => onCreate(kind)}>
            {kind === "secret" ? "Create server key" : "Create browser key"}
          </Button>
        )}
      </header>
      <Table>
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr>
            <Th>Key</Th>
            <Th>Created</Th>
            <Th>Status</Th>
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => (
            <Tr key={k.id}>
              <Td className="font-mono">{k.prefix}…</Td>
              <Td className="whitespace-nowrap text-text-muted">{fmt(k.createdAt)}</Td>
              <Td>{k.revokedAt ? <Chip tone="neutral">Revoked</Chip> : <Chip tone="good">Active</Chip>}</Td>
              <Td align="right">
                {canWrite && !k.revokedAt && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => onRevoke(k)}
                    aria-label={`Revoke key ${k.prefix}…`}
                    className="text-bad hover:text-bad"
                  >
                    Revoke
                  </Button>
                )}
              </Td>
            </Tr>
          ))}
          {rows.length === 0 && (
            <Tr>
              <Td colSpan={4} className="text-text-muted">
                No keys yet.
              </Td>
            </Tr>
          )}
        </tbody>
      </Table>
    </section>
  );
}
