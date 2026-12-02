"use client";

import { useEffect, useRef } from "react";
import type { LandingIntent } from "@/server/landing/data";
import { formatCount } from "@/lib/format";
import { INK, rng, runScene, type Scene } from "./canvas";
import { signedPercent } from "./format";

const POINTS = 224;
const CELL = 7;
const LEVELS = 14;
/** The loop: 2 s scattered, 4 s gathering, 4 s formed, 2 s scattering. */
const LOOP_SECONDS = 12;
const FORMED_AT = 6;
/** Below this width only the top intent and the hot one are labelled, or the labels collide. */
const NARROW = 480;

/** Where each intent's hill sits, as fractions of the canvas (largest intent first). */
const SLOTS: readonly (readonly [number, number])[] = [
  [0.3, 0.3], [0.68, 0.24], [0.56, 0.5], [0.22, 0.7], [0.78, 0.62], [0.42, 0.82], [0.12, 0.42], [0.86, 0.88],
];

/** Marching squares: for each corner pattern, the pairs of cell edges a contour line joins. */
const SEGMENTS: Record<number, readonly (readonly [number, number])[]> = {
  1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
  8: [[2, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[1, 2]], 12: [[1, 3]], 13: [[0, 1]], 14: [[3, 0]],
};

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

type Center = { x: number; y: number; intent: LandingIntent; weight: number };
type Point = { hx: number; hy: number; tx: number; ty: number; c: number; phase: number; speed: number };

function terrainScene(
  ctx: CanvasRenderingContext2D,
  fontFamily: string,
  intents: LandingIntent[],
  opts: { labels: boolean; wide: boolean; onPhase?: (phase: string) => void },
): Scene {
  let W = 0;
  let H = 0;
  let cols = 0;
  let rows = 0;
  let centers: Center[] = [];
  let points: Point[] = [];
  let field = new Float32Array(0);
  let peak = 1;
  let sigma = 1;

  /** Adds a Gaussian bump to the height field under every position. */
  function splat(positions: (readonly [number, number])[]) {
    const reach = Math.ceil((3 * sigma) / CELL);
    field.fill(0);
    for (const [x, y] of positions) {
      const ci = Math.round(x / CELL);
      const cj = Math.round(y / CELL);
      for (let j = Math.max(0, cj - reach); j <= Math.min(rows - 1, cj + reach); j++)
        for (let i = Math.max(0, ci - reach); i <= Math.min(cols - 1, ci + reach); i++) {
          const dx = i * CELL - x;
          const dy = j * CELL - y;
          field[j * cols + i]! += Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        }
    }
  }

  function contours() {
    for (let level = 1; level <= LEVELS; level++) {
      const iso = peak * (0.06 + (0.9 * level) / LEVELS);
      const major = level % 4 === 0;
      ctx.strokeStyle = major
        ? `rgba(${INK.accentBright},${0.3 + (level / LEVELS) * 0.4})`
        : `rgba(${INK.accent},${0.1 + (level / LEVELS) * 0.28})`;
      ctx.lineWidth = major ? 0.9 : 0.6;
      ctx.beginPath();
      const lerp = (p: number, q: number) => (CELL * (iso - p)) / (q - p);
      for (let j = 0; j < rows - 1; j++)
        for (let i = 0; i < cols - 1; i++) {
          const a = field[j * cols + i]!;
          const b = field[j * cols + i + 1]!;
          const c = field[(j + 1) * cols + i + 1]!;
          const d = field[(j + 1) * cols + i]!;
          const pattern = (a > iso ? 1 : 0) | (b > iso ? 2 : 0) | (c > iso ? 4 : 0) | (d > iso ? 8 : 0);
          const segments = SEGMENTS[pattern];
          if (!segments) continue;
          const x = i * CELL;
          const y = j * CELL;
          const edges = [
            [x + lerp(a, b), y],
            [x + CELL, y + lerp(b, c)],
            [x + lerp(d, c), y + CELL],
            [x, y + lerp(a, d)],
          ] as const;
          for (const [m, n] of segments) {
            ctx.moveTo(edges[m]![0], edges[m]![1]);
            ctx.lineTo(edges[n]![0], edges[n]![1]);
          }
        }
      ctx.stroke();
    }
  }

  function labels(alpha: number) {
    ctx.font = `500 10px ${fontFamily}`;
    const top = W < NARROW ? 1 : 3;
    for (const { x, y, intent } of centers.filter((c, i) => i < top || c.intent.hot)) {
      const colour = intent.hot ? INK.hot : INK.text;
      const onRight = x > W * 0.5;
      const side = onRight ? -1 : 1;
      const name = intent.label.toUpperCase();
      const count =
        `▲ ${formatCount(intent.sessions)} SESSIONS` +
        (intent.hot && intent.trendPct !== null ? ` · ${signedPercent(intent.trendPct)}` : "");
      const width = Math.min(W - 32, Math.max(ctx.measureText(name).width, ctx.measureText(count).width));
      const textX = onRight ? Math.max(x - 28, width + 16) : Math.min(x + 28, W - 16 - width);
      ctx.strokeStyle = `rgba(${colour},${alpha * 0.7})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + side * 10, y - 10);
      ctx.lineTo(x + side * 24, y - 24);
      ctx.stroke();
      ctx.textAlign = onRight ? "right" : "left";
      ctx.fillStyle = `rgba(${colour},${alpha})`;
      ctx.fillText(name, textX, y - 30, W - 32);
      ctx.fillStyle = `rgba(${INK.muted},${alpha})`;
      ctx.fillText(count, textX, y - 17, W - 32);
      ctx.textAlign = "left";
    }
  }

  return {
    build(width, height) {
      W = width;
      H = height;
      cols = Math.ceil(W / CELL) + 1;
      rows = Math.ceil(H / CELL) + 1;
      field = new Float32Array(cols * rows);
      sigma = opts.wide ? W / 16 : 46 * (Math.min(W, H) / 640);

      const random = rng(224);
      const shown = intents.slice(0, SLOTS.length);
      const max = Math.max(1, ...shown.map((i) => i.sessions));
      const total = Math.max(1, shown.reduce((sum, i) => sum + i.sessions, 0));
      // `weight` sizes the cluster: 30 for the largest intent, whatever the live counts are.
      centers = shown.map((intent, i) => ({
        x: W * SLOTS[i]![0],
        y: H * SLOTS[i]![1],
        intent,
        weight: (30 * intent.sessions) / max,
      }));
      points = centers.flatMap((center, c) =>
        Array.from({ length: Math.round((center.intent.sessions / total) * POINTS) }, () => {
          const angle = random() * 6.283;
          const radius = Math.sqrt(random()) * (8 + center.weight * 0.8);
          return {
            hx: random() * W,
            hy: random() * H,
            tx: center.x + Math.cos(angle) * radius,
            ty: center.y + Math.sin(angle) * radius,
            c,
            phase: random() * 6.28,
            speed: 0.4 + random() * 0.6,
          };
        }),
      );
      splat(points.map((p) => [p.tx, p.ty]));
      peak = field.reduce((m, v) => Math.max(m, v), 0) || 1;
    },

    draw(seconds, still) {
      const t = still ? FORMED_AT : seconds;
      const u = still ? FORMED_AT : t % LOOP_SECONDS;
      const gathered = u < 2 ? 0 : u < 6 ? ease((u - 2) / 4) : u < 10 ? 1 : 1 - ease((u - 10) / 2);
      opts.onPhase?.(gathered > 0.95 ? "INTENTS" : gathered < 0.05 ? "SESSIONS" : "GATHERING…");

      const positions = points.map((p) => {
        const wx = p.hx + Math.sin(t * 0.3 * p.speed + p.phase) * 24;
        const wy = p.hy + Math.cos(t * 0.25 * p.speed + p.phase) * 24;
        return [
          wx + (p.tx + Math.cos(t * p.speed + p.phase) * 3 - wx) * gathered,
          wy + (p.ty + Math.sin(t * p.speed + p.phase) * 3 - wy) * gathered,
        ] as const;
      });
      splat(positions);
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++)
          field[j * cols + i]! +=
            peak * 0.07 * (1 + Math.sin(i * CELL * 0.012 + t * 0.2) * Math.cos(j * CELL * 0.015 - t * 0.15));

      ctx.clearRect(0, 0, W, H);
      contours();
      points.forEach((p, i) => {
        ctx.fillStyle = centers[p.c]!.intent.hot ? `rgba(${INK.hot},.85)` : `rgba(${INK.point},.7)`;
        ctx.beginPath();
        ctx.arc(positions[i]![0], positions[i]![1], 1.4, 0, 6.283);
        ctx.fill();
      });
      const alpha = opts.labels ? Math.max(0, (gathered - 0.75) / 0.25) : 0;
      if (alpha > 0) labels(alpha);
    },
  };
}

/**
 * "Demand takes shape": session points gather into intents and raise contour hills. `hero` animates
 * with labels and a phase caption; `still` draws the formed hills once, with no labels.
 */
export function TerrainCanvas({
  intents,
  mode,
  wide = false,
}: {
  intents: LandingIntent[];
  mode: "hero" | "still";
  wide?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<HTMLSpanElement>(null);
  const hero = mode === "hero";

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const scene = terrainScene(ctx, getComputedStyle(canvas).fontFamily, intents, {
      labels: hero,
      wide,
      onPhase: (phase) => {
        const el = phaseRef.current;
        if (el && el.textContent !== phase) el.textContent = phase;
      },
    });
    return runScene(canvas, ctx, scene, { still: !hero, everyNth: 2 });
  }, [intents, hero, wide]);

  return (
    <>
      <canvas ref={canvasRef} className="mono" aria-hidden />
      {hero && (
        <div className="tag top mono">
          <span>FIG. 1 — DEMAND TAKES SHAPE</span>
          <span ref={phaseRef}>SESSIONS</span>
        </div>
      )}
    </>
  );
}
