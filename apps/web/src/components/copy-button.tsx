"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toastFor } from "@/lib/toast-for";

/** Copies `text` to the clipboard; toasts "Copied", or the failure, never success on failure. */
export function CopyButton({ text, label = "Copy", what }: { text: string; label?: string; what: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    let t: ReturnType<typeof toastFor>;
    try {
      await navigator.clipboard.writeText(text);
      t = toastFor({ ok: true }, "Copied");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      t = { kind: "error", text: `Could not copy; select the ${what} and copy it manually` };
    }
    if (t.kind === "success") toast.success(t.text);
    else toast.error(t.text);
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={copy}>
      {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {copied ? "Copied" : label}
    </Button>
  );
}
