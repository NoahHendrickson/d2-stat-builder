"use client";

import { memo, useEffect, useRef, useState } from "react";
import { SITE_ICONS, useSiteIcon } from "@/lib/site-icon";
import { cn } from "@/lib/utils";

/** The site icons are 24×24 pixel-art grids (public/favicons). */
const GRID = 24;
const PIXELS = GRID * GRID;
/** How long each icon sits whole before dissolving into the next. */
const HOLD_MS = 900;
/** One icon replacing the last, pixel by pixel. */
const DISSOLVE_MS = 1100;

/** Delay before preloading icons 2..N for the dissolve loop (well under HOLD_MS = 900). */
const DEFER_REST_MS = 400;

/** Shared scratch canvas so repeated 24×24 readbacks stay CPU-backed without GPU stalls. */
let scratchCtx: CanvasRenderingContext2D | null = null;
function getScratchCtx(): CanvasRenderingContext2D | null {
  if (!scratchCtx) {
    const canvas = document.createElement("canvas");
    canvas.width = GRID;
    canvas.height = GRID;
    scratchCtx = canvas.getContext("2d", { willReadFrequently: true });
  }
  return scratchCtx;
}

/** Rasterizes a site icon at its native 24×24, one RGBA word per art pixel. */
function loadIconPixels(src: string): Promise<Uint32Array> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => {
      const ctx = getScratchCtx();
      if (!ctx) return reject(new Error("no 2d context"));
      ctx.clearRect(0, 0, GRID, GRID);
      ctx.drawImage(img, 0, 0, GRID, GRID);
      try {
        resolve(new Uint32Array(ctx.getImageData(0, 0, GRID, GRID).data.buffer));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}

/** Every pixel index once, in random order: the order a dissolve swaps them in. */
function shuffledPixels(): Uint16Array {
  const order = new Uint16Array(PIXELS);
  for (let i = 0; i < PIXELS; i++) order[i] = i;
  for (let i = PIXELS - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * The site icons (Settings → site icon) in turn, each dissolving into the next one
 * random pixel at a time. Starts on the player's picked icon. A 24×24 canvas scaled up
 * with pixelated sampling, so every art pixel stays a crisp square. Reduced motion
 * shows the first icon still. Memoized so the loader's per-frame progress updates
 * never touch it; size it with `className`.
 */
export const PixelDissolve = memo(function PixelDissolve({ className }: { className?: string }) {
  const { id: startId } = useSiteIcon();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [animating, setAnimating] = useState(false);
  const start = Math.max(0, SITE_ICONS.findIndex((i) => i.id === startId));
  const firstSrc = SITE_ICONS[start].src;

  useEffect(() => {
    const ordered = [...SITE_ICONS.slice(start), ...SITE_ICONS.slice(0, start)];
    let cancelled = false;
    let raf = 0;

    // Fast warm loads (<300ms) only ever show the first static icon before fading out,
    // so skip creating a 2D canvas + getImageData readback until DEFER_REST_MS.
    const restTimer = setTimeout(() => {
      if (cancelled || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      Promise.all(ordered.map((i) => loadIconPixels(i.src))).then(
        (icons) => {
          if (cancelled) return;
          const ctx = canvasRef.current?.getContext("2d");
          if (!ctx) return;
          const frame = new ImageData(GRID, GRID);
          const framePx = new Uint32Array(frame.data.buffer);
          framePx.set(icons[0]);
          ctx.putImageData(frame, 0, 0);
          setAnimating(true);
          let from = 0;
          let order = shuffledPixels();
          let swapped = 0;
          let dissolving = false;
          let phaseStart = performance.now() - DEFER_REST_MS;
          const tick = (now: number) => {
            const t = now - phaseStart;
            if (!dissolving) {
              if (t >= HOLD_MS) {
                dissolving = true;
                phaseStart = now;
              }
            } else {
              // Ease in and out so the swap starts and ends on a trickle of pixels.
              const p = Math.min(1, t / DISSOLVE_MS);
              const goal = Math.round(PIXELS * p * p * (3 - 2 * p));
              const to = icons[(from + 1) % icons.length];
              for (; swapped < goal; swapped++) framePx[order[swapped]] = to[order[swapped]];
              ctx.putImageData(frame, 0, 0);
              if (swapped === PIXELS) {
                from = (from + 1) % icons.length;
                order = shuffledPixels();
                swapped = 0;
                dissolving = false;
                phaseStart = now;
              }
            }
            raf = requestAnimationFrame(tick);
          };
          raf = requestAnimationFrame(tick);
        },
        () => {},
      );
    }, DEFER_REST_MS);

    return () => {
      cancelled = true;
      clearTimeout(restTimer);
      cancelAnimationFrame(raf);
    };
  }, [start]);

  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-block shadow-[0_12px_32px_rgb(0_0_0/0.35)]",
        className,
      )}
    >
      {!animating && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={firstSrc}
          alt=""
          width={GRID}
          height={GRID}
          className="size-full [image-rendering:pixelated]"
        />
      )}
      <canvas
        ref={canvasRef}
        width={GRID}
        height={GRID}
        className={cn(
          "size-full [image-rendering:pixelated]",
          !animating && "hidden",
        )}
      />
    </span>
  );
});
