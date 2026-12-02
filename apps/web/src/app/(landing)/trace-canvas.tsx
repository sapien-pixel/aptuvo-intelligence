"use client";

import { useEffect, useRef } from "react";
import { INK, rng, runScene, type Scene } from "./canvas";

const LANES = 6;
const TOP = 52;
const BOTTOM = 40;
const TOOLS = ["search_trips", "get_trip_details", "save_itinerary"] as const;
/** The moment the reduced-motion frame shows. */
const STILL_AT = 4;
const CALLOUT_SECONDS = 2.4;

type Mark = { x: number; type: "id" | "err" | "ui" | "call"; tool: string };
type Lane = { y: number; marks: Mark[]; id: string; speed: number };
type Callout = { x: number; y: number; born: number; text: string; colour: string };

function traceScene(ctx: CanvasRenderingContext2D, fontFamily: string): Scene {
  let W = 0;
  let H = 0;
  let lanes: Lane[] = [];
  let callouts: Callout[] = [];
  const seen = new Set<string>();

  function drawMark({ type }: Mark, x: number, y: number) {
    ctx.beginPath();
    if (type === "call") {
      ctx.strokeStyle = `rgba(${INK.accentSoft},.75)`;
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x, y + 6);
      ctx.stroke();
    } else if (type === "ui") {
      ctx.fillStyle = `rgba(${INK.widget},.85)`;
      ctx.arc(x, y, 2, 0, 6.283);
      ctx.fill();
    } else if (type === "id") {
      ctx.fillStyle = `rgb(${INK.warn})`;
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x + 5, y);
      ctx.lineTo(x, y + 5);
      ctx.lineTo(x - 5, y);
      ctx.fill();
    } else {
      ctx.strokeStyle = `rgb(${INK.bad})`;
      ctx.lineWidth = 1.3;
      ctx.moveTo(x - 3.5, y - 3.5);
      ctx.lineTo(x + 3.5, y + 3.5);
      ctx.moveTo(x + 3.5, y - 3.5);
      ctx.lineTo(x - 3.5, y + 3.5);
      ctx.stroke();
      ctx.lineWidth = 1;
    }
  }

  return {
    build(width, height) {
      W = width;
      H = height;
      const random = rng(91);
      const gap = (H - BOTTOM - TOP) / (LANES - 1);
      lanes = Array.from({ length: LANES }, (_, i) => {
        const marks: Mark[] = [];
        let x = random() * 60;
        while (x < W * 3) {
          x += 16 + random() * 60;
          const q = random();
          marks.push({
            x,
            type: q < 0.03 ? "id" : q < 0.05 ? "err" : q < 0.3 ? "ui" : "call",
            tool: TOOLS[Math.floor(random() * TOOLS.length)]!,
          });
        }
        return {
          y: TOP + i * gap,
          marks,
          id: `anon_${Math.floor(random() * 0xffff).toString(16).padStart(4, "0")}`,
          speed: 34 + random() * 18,
        };
      });
    },

    draw(seconds, still) {
      const t = still ? STILL_AT : seconds;
      const scan = W * 0.66;
      const span = W * 3;
      ctx.clearRect(0, 0, W, H);
      ctx.font = `400 9px ${fontFamily}`;
      for (const lane of lanes) {
        ctx.strokeStyle = `rgba(${INK.accent},.12)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, lane.y);
        ctx.lineTo(W, lane.y);
        ctx.stroke();
        const shift = (t * lane.speed) % span;
        for (const mark of lane.marks) {
          const x = ((((mark.x - shift) % span) + span) % span) - 60;
          if (x < -10 || x > W + 10) continue;
          drawMark(mark, x, lane.y);
          if (mark.type !== "id" && mark.type !== "err") continue;
          if (still || Math.abs(x - scan) >= 1.5) continue;
          const key = `${lane.id}${mark.x}:${Math.floor((t * lane.speed) / span)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          callouts.push({
            x: scan,
            y: lane.y,
            born: t,
            text: `${mark.type === "id" ? "MADE-UP ID" : "ERROR"} · ${mark.tool}`,
            colour: mark.type === "id" ? INK.warn : INK.bad,
          });
        }
        ctx.fillStyle = `rgba(${INK.muted},.8)`;
        ctx.fillText(lane.id, 12, lane.y - 8);
      }
      ctx.strokeStyle = `rgba(${INK.accentBright},.6)`;
      ctx.beginPath();
      ctx.moveTo(scan, 34);
      ctx.lineTo(scan, H - 30);
      ctx.stroke();

      ctx.font = `500 9.5px ${fontFamily}`;
      callouts = still ? [] : callouts.filter((c) => t - c.born < CALLOUT_SECONDS);
      for (const c of callouts) {
        const alpha = Math.min(1, (CALLOUT_SECONDS - (t - c.born)) / 0.6);
        const w = ctx.measureText(c.text).width + 10;
        const x = Math.min(c.x + 24, W - w - 6);
        ctx.fillStyle = `rgba(${INK.bg},${alpha * 0.92})`;
        ctx.fillRect(x, c.y - 22, w, 16);
        ctx.strokeStyle = `rgba(${c.colour},${alpha * 0.6})`;
        ctx.strokeRect(x, c.y - 22, w, 16);
        ctx.fillStyle = `rgba(${c.colour},${alpha})`;
        ctx.fillText(c.text, x + 5, c.y - 11);
      }
    },
  };
}

/** An illustration, not data: six made-up sessions' tool calls scrolling past a scan line, which calls out made-up IDs and errors. */
export function TraceCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const scene = traceScene(ctx, getComputedStyle(canvas).fontFamily);
    return runScene(canvas, ctx, scene);
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="mono" />
      <div className="mtag top mono">
        <span>TRACE · ILLUSTRATION</span>
        <span>SIMULATED</span>
      </div>
    </>
  );
}
