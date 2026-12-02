"use client";

import { useEffect, useRef, useState } from "react";
import { formatCount } from "@/lib/format";

/** Counts a `[data-count]` element up from 0, ending on the exact text the server rendered. */
function countUp(el: HTMLElement) {
  const final = el.textContent ?? "";
  const end = Number(el.dataset.count);
  const prefix = el.dataset.prefix ?? "";
  const suffix = el.dataset.suffix ?? "";
  const t0 = performance.now();
  const frame = (t: number) => {
    const p = Math.max(0, Math.min(1, (t - t0) / 1100));
    el.textContent = p < 1 ? `${prefix}${formatCount(end * (1 - (1 - p) ** 3))}${suffix}` : final;
    if (p < 1) requestAnimationFrame(frame);
  };
  frame(t0);
}

/**
 * Fades its children in when scrolled to. The server renders the final, visible state; only once
 * JavaScript runs is a block still below the fold hidden, so the page reads the same without it.
 */
export function Reveal({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"hidden" | "in" | undefined>(undefined);

  useEffect(() => {
    const el = ref.current;
    if (!el || phase === "in" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (phase === undefined) {
          const belowFold = entry.boundingClientRect.top >= window.innerHeight;
          if (belowFold) setPhase("hidden");
          else io.disconnect(); // already on screen (or scrolled past): leave it as it is
        } else if (entry.isIntersecting) {
          io.disconnect();
          setPhase("in");
          el.querySelectorAll<HTMLElement>("[data-count]").forEach(countUp);
        }
      },
      { threshold: phase === undefined ? 0 : 0.25 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [phase]);

  return (
    <div ref={ref} className={className} data-reveal={phase ?? ""}>
      {children}
    </div>
  );
}
