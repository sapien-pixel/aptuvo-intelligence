"use client";

import { RotateCw } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { refreshBriefingAction } from "./actions";

export function RefreshButton({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending || !canWrite}
      title={canWrite ? undefined : "Read-only demo"}
      onClick={() =>
        start(async () => {
          try {
            const r = await refreshBriefingAction(projectId);
            if (r.ok) toast.success("Briefing refreshed.");
            else toast(r.message);
          } catch {
            toast.error("Couldn't refresh the Briefing. Try again in a moment.");
          }
        })
      }
    >
      <RotateCw className={cn("size-3.5", pending && "animate-spin")} aria-hidden />
      {pending ? "Refreshing…" : "Refresh now"}
    </Button>
  );
}
