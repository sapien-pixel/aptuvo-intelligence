/** Deterministic random numbers (mulberry32): the art looks the same on every visit. */
export function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * RGB triples for the art. The art panels are dark in both themes (they carry the `dark` class), so
 * these are the dark tokens' values, plus three tints of the accent.
 */
export const INK = {
  accent: "124,132,232", // --accent
  accentBright: "176,182,255",
  accentSoft: "160,166,245",
  point: "205,210,255",
  text: "230,230,234", // --text
  muted: "138,139,147", // --text-muted
  bg: "12,13,15", // --bg
  hot: "232,102,159", // --chart-2
  widget: "26,163,196", // --chart-3
  warn: "229,168,59", // --warn
  bad: "242,120,92", // --bad
} as const;

export type Scene = {
  /** Called with the CSS size, at mount and after every resize. */
  build: (width: number, height: number) => void;
  /** `still` draws the complete, motionless frame. */
  draw: (seconds: number, still: boolean) => void;
};

/**
 * Runs a scene on a canvas: animated while on screen, or one still frame when `still` is set or the
 * visitor prefers reduced motion. `everyNth` skips frames. Returns the cleanup.
 */
export function runScene(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  { still = false, everyNth = 1 }: { still?: boolean; everyNth?: number } = {},
): () => void {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const t0 = performance.now();
  let visible = false;
  let raf = 0;
  let frame = 0;
  let width = 0;
  let height = 0;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;

  const isStill = () => still || reduced.matches;
  const loop = (now: number) => {
    raf = 0;
    if (!visible || isStill() || width === 0) return;
    if (frame++ % everyNth === 0) scene.draw((now - t0) / 1000, false);
    raf = requestAnimationFrame(loop);
  };
  const refresh = () => {
    if (width === 0) return;
    if (isStill()) scene.draw(0, true);
    else if (visible && raf === 0) raf = requestAnimationFrame(loop);
  };
  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === width && h === height) return;
    width = w && h ? w : 0;
    height = h;
    if (width === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scene.build(w, h);
    refresh();
  };

  resize();
  const resizes = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 150);
  });
  resizes.observe(canvas);
  const views = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1]?.isIntersecting ?? false;
    refresh();
  });
  views.observe(canvas);
  reduced.addEventListener("change", refresh);
  // A still frame drawn before the label font arrived would keep the fallback font.
  let live = true;
  void document.fonts.ready.then(() => {
    if (live && isStill()) refresh();
  });

  return () => {
    live = false;
    visible = false;
    cancelAnimationFrame(raf);
    clearTimeout(resizeTimer);
    resizes.disconnect();
    views.disconnect();
    reduced.removeEventListener("change", refresh);
  };
}
