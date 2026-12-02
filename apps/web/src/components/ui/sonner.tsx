"use client";

import { useSyncExternalStore } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

/** Toasts follow the token palette, so they switch with the `dark` class without a theme provider. */
function Toaster(props: ToasterProps) {
  const dark = useSyncExternalStore(subscribe, isDark, () => true);
  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      position="bottom-right"
      style={
        {
          "--normal-bg": "var(--panel)",
          "--normal-text": "var(--text)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--panel)",
          "--success-text": "var(--good)",
          "--success-border": "var(--border)",
          "--error-bg": "var(--panel)",
          "--error-text": "var(--bad)",
          "--error-border": "var(--border)",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "!shadow-md !text-[13px]" } }}
      {...props}
    />
  );
}

export { Toaster };
