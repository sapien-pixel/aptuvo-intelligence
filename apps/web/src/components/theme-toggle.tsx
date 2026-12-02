"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { setThemeCookie } from "@/lib/theme";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

const isDark = () => document.documentElement.classList.contains("dark");

export function ThemeToggle() {
  // Server snapshot is "dark" (the default); the init script may have set light before hydration,
  // in which case React re-renders with the client snapshot without a hydration mismatch.
  const dark = useSyncExternalStore(subscribe, isDark, () => true);
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={() => setThemeCookie(dark ? "light" : "dark")}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="inline-flex size-8 items-center justify-center rounded-md text-text-muted outline-none hover:bg-panel-hover hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
