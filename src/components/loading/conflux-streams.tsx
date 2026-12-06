"use client";

import { memo, useEffect, useRef } from "react";
import { SHADE_RGB, STREAMS_FPS, STREAMS_GRID, paintStreams } from "@/lib/conflux-streams";
import { cn } from "@/lib/utils";

/**
 * The loader: the Conflux mark with light streaming out of it (see
 * lib/conflux-streams). A 36×36 canvas scaled up with pixelated sampling, so size it with
 * `className` at a multiple of 36px to keep every art pixel square. Reduced motion shows the
 * mark still. Memoized so the loader's progress updates never touch it.
 */
export const ConfluxStreams = memo(function ConfluxStreams({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const ranks = new Uint8Array(STREAMS_GRID * STREAMS_GRID);
    const image = new ImageData(STREAMS_GRID, STREAMS_GRID);
    const draw = (tick: number) => {
      paintStreams(ranks, tick);
      const px = image.data;
      for (let i = 0; i < ranks.length; i++) {
        const [r, g, b] = SHADE_RGB[ranks[i]];
        px[i * 4] = r;
        px[i * 4 + 1] = g;
        px[i * 4 + 2] = b;
        px[i * 4 + 3] = ranks[i] ? 255 : 0;
      }
      ctx.putImageData(image, 0, 0);
    };

    draw(0);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = performance.now();
    let last = 0;
    let raf = 0;
    const loop = (now: number) => {
      const tick = Math.floor(((now - start) / 1000) * STREAMS_FPS);
      if (tick !== last) {
        last = tick;
        draw(tick);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <canvas
      ref={canvasRef}
      width={STREAMS_GRID}
      height={STREAMS_GRID}
      aria-hidden
      className={cn("[image-rendering:pixelated]", className)}
    />
  );
});
