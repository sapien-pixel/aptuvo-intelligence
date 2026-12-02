"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toastFor } from "@/lib/toast-for";
import { setDefaultFunnelAction } from "./actions";

export function SetDefaultButton({ projectId, funnelId }: { projectId: string; funnelId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            let t: ReturnType<typeof toastFor>;
            try {
              const r = await setDefaultFunnelAction(projectId, funnelId);
              t = toastFor(r.ok ? r : { ok: false, error: "Could not set default" }, "Default funnel updated.");
            } catch {
              t = { kind: "error", text: "Could not set default" };
            }
            if (t.kind === "success") toast.success(t.text);
            else {
              setError(t.text);
              toast.error(t.text);
            }
          })
        }
      >
        Set as default
      </Button>
      {error && (
        <span role="alert" className="text-xs text-bad">
          {error}
        </span>
      )}
    </>
  );
}
