"use client";

import { useSyncExternalStore } from "react";
import { CRAFT_FILL, CRAFT_GLYPHS } from "@/components/craft-glyph-paths";
import { useHydrated } from "@/lib/use-hydrated";
import { createIdleQueue } from "@/lib/when-idle";

/** Baked raster size (2× of the 96-unit Bungie icon grid) for crisp Retina tiles. */
const BAKED_SIZE = 192;
const SCALE_96 = BAKED_SIZE / 96;

/**
 * Watermark geometry on the 96-unit grid (Figma 173:311):
 * - Left black fade strip: x 0–25 (25 / 96 = 26.042%), 75% black fading out at 95%.
 * - Season glyph shift: -1.5 units of 96 (-1.5625%) to centre Bungie's x 14 glyph on x 12.5.
 */
const WATERMARK_STRIP_WIDTH_PCT = 25 / 96;
const WATERMARK_GLYPH_SHIFT_PCT = -1.5 / 96;

/** Crafted / enhanced glyph geometry on the 96-unit grid (bottom-right corner). */
export const CRAFT_GLYPH_SIZE = { crafted: 14.7, enhanced: 17 } as const;
export const CRAFT_GLYPH_X = 96 - 12.5;
export const CRAFT_GLYPH_Y = 80.5;
/** Reference tile icon width (Large tile = 60px frame, 58px icon) for baking the 2px glow. */
const CRAFT_GLOW_REF_PX = 58;

/**
 * Tier pip geometry on the watermark's 96-unit grid (Figma 173:311): rounded squares
 * turned 45° (7.64 a side, so 10.8 across), centred on the strip's x 12.5 axis, 13.3
 * apart from y 32.8.
 */
export const PIP_X = 12.5;
export const PIP_SIDE = 7.64;
export const PIP_FIRST_Y = 32.8;
export const PIP_STEP = 13.3;

const PIP_STOPS = {
  gold: [
    [0, "#F4BE0C"],
    [0.125, "#F5C41B"],
    [0.25, "#F7CA2A"],
    [0.5, "#F9D649"],
    [0.75, "#FCE368"],
    [1, "#FFEF86"],
  ],
  purple: [
    [0, "#A58BE0"],
    [0.125, "#AE96E5"],
    [0.25, "#B8A2EA"],
    [0.5, "#C9B8F0"],
    [0.75, "#DCCFF6"],
    [1, "#EEE7FC"],
  ],
  white: [
    [0, "#D6D6D6"],
    [0.25, "#E4E4E4"],
    [0.5, "#F2F2F2"],
    [1, "#FFFFFF"],
  ],
} as const;

export type CraftKind = keyof typeof CRAFT_GLYPHS;

/**
 * Converts RGBA pixels in place using the CSS Masking Level 1 `mask-mode: luminance`
 * formula over solid white: each pixel becomes `(255, 255, 255, round(lum * alpha))`.
 */
export function luminanceToWhiteAlpha(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const a = data[i + 3]!;
    const lum = Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * (a / 255));
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = lum;
  }
}

/**
 * Watermark cache: keyed by full Bungie watermark URL (~30–45 unique season PNGs across
 * the whole game). `null` records a failed conversion (e.g. CORS error or missing canvas)
 * so we don't retry and the caller keeps the CSS `mask-mode: luminance` fallback.
 */
const watermarkCache = new Map<string, string | null>();
const watermarkListeners = new Map<string, Set<() => void>>();
const watermarkInFlight = new Set<string>();
const watermarkQueue = createIdleQueue({ sliceMs: 6, timeoutMs: 200 });

function notifyWatermark(url: string) {
  const listeners = watermarkListeners.get(url);
  if (!listeners) return;
  for (const fn of listeners) fn();
}

function bakeWatermarkCanvas(img: HTMLImageElement): string | null {
  const srcW = img.naturalWidth || 96;
  const srcH = img.naturalHeight || 96;
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
  if (!srcCtx) return null;
  srcCtx.drawImage(img, 0, 0, srcW, srcH);
  const imageData = srcCtx.getImageData(0, 0, srcW, srcH);
  luminanceToWhiteAlpha(imageData.data);
  srcCtx.putImageData(imageData, 0, 0);

  // Composite at 2× so the -1.5625% (-1.5/96) shift lands on exact integer pixels (-3px).
  const outW = srcW * 2;
  const outH = srcH * 2;
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext("2d");
  if (!ctx) return null;

  const strip = ctx.createLinearGradient(0, 0, 0, outH * 0.95);
  strip.addColorStop(0, "rgba(0, 0, 0, 0.75)");
  strip.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = strip;
  ctx.fillRect(0, 0, outW * WATERMARK_STRIP_WIDTH_PCT, outH);

  ctx.drawImage(
    srcCanvas,
    WATERMARK_GLYPH_SHIFT_PCT * outW,
    WATERMARK_GLYPH_SHIFT_PCT * outH,
    outW,
    outH,
  );
  return out.toDataURL("image/png");
}

function ensureWatermarkBaked(url: string) {
  if (typeof document === "undefined" || watermarkCache.has(url) || watermarkInFlight.has(url)) {
    return;
  }
  watermarkInFlight.add(url);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    void watermarkQueue
      .run(() => bakeWatermarkCanvas(img))
      .then((dataUrl) => {
        watermarkCache.set(url, dataUrl);
        watermarkInFlight.delete(url);
        notifyWatermark(url);
      })
      .catch(() => {
        watermarkCache.set(url, null);
        watermarkInFlight.delete(url);
      });
  };
  img.onerror = () => {
    watermarkCache.set(url, null);
    watermarkInFlight.delete(url);
  };
  img.src = url;
}

/**
 * Returns a cached PNG data URL containing the left black fade strip + luminance-masked
 * white season glyph (already shifted), or `undefined` while loading / on fallback.
 */
export function useBakedWatermark(url: string): string | undefined {
  return useSyncExternalStore(
    (onStoreChange) => {
      let listeners = watermarkListeners.get(url);
      if (!listeners) watermarkListeners.set(url, (listeners = new Set()));
      listeners.add(onStoreChange);
      ensureWatermarkBaked(url);
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0) watermarkListeners.delete(url);
      };
    },
    () => watermarkCache.get(url) ?? undefined,
    () => undefined,
  );
}

const bakedCraftCache = new Map<CraftKind, string | null>();

function bakeCraftOverlay(kind: CraftKind): string | null {
  if (typeof document === "undefined" || typeof Path2D !== "function") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = BAKED_SIZE;
    canvas.height = BAKED_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    // Corner radial glow: radial-gradient(circle at 100% 100%, rgb(219 100 75 / 0.55), transparent 32%).
    const radius = BAKED_SIZE * Math.SQRT2 * 0.32;
    const grad = ctx.createRadialGradient(BAKED_SIZE, BAKED_SIZE, 0, BAKED_SIZE, BAKED_SIZE, radius);
    grad.addColorStop(0, "rgba(219, 100, 75, 0.55)");
    grad.addColorStop(1, "rgba(219, 100, 75, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, BAKED_SIZE, BAKED_SIZE);

    // Glyph with drop-shadow-[0_0_2px_rgb(219_100_75/0.75)].
    // Canvas shadowBlur uses sigma = shadowBlur / 2, whereas CSS drop-shadow(0 0 2px) uses sigma = 2px.
    const glyph = CRAFT_GLYPHS[kind];
    const glyphScale = CRAFT_GLYPH_SIZE[kind] / Math.max(glyph.width, glyph.height);
    const w = glyph.width * glyphScale;
    const h = glyph.height * glyphScale;
    const x = (CRAFT_GLYPH_X - w / 2) * SCALE_96;
    const y = (CRAFT_GLYPH_Y - h / 2) * SCALE_96;
    const pathScale = glyphScale * SCALE_96;

    ctx.save();
    ctx.shadowColor = "rgba(219, 100, 75, 0.75)";
    ctx.shadowBlur = 4 * (BAKED_SIZE / CRAFT_GLOW_REF_PX);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = CRAFT_FILL;
    ctx.translate(x, y);
    ctx.scale(pathScale, pathScale);
    // Combine all subpaths into one Path2D so the shadow casts once like SVG filter: drop-shadow.
    ctx.fill(new Path2D(glyph.paths.join(" ")));
    ctx.restore();

    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/**
 * Pre-renders the static crafted / enhanced bottom-right corner overlay (corner radial glow
 * + glyph + red drop-shadow) once per kind, avoiding per-tile GPU blur passes and SVG nodes.
 */
export function useBakedCraftOverlay(kind: CraftKind): string | undefined {
  const hydrated = useHydrated();
  if (!hydrated) return undefined;
  let cached = bakedCraftCache.get(kind);
  if (cached === undefined) {
    cached = bakeCraftOverlay(kind);
    bakedCraftCache.set(kind, cached);
  }
  return cached ?? undefined;
}

const bakedPipsCache = new Map<number, string | null>();

function bakeTierPips(tier: number): string | null {
  if (typeof document === "undefined" || tier < 2 || tier > 5) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = BAKED_SIZE;
    canvas.height = BAKED_SIZE;
    const ctx = canvas.getContext("2d");
    if (
      !ctx ||
      typeof ctx.createConicGradient !== "function" ||
      typeof ctx.roundRect !== "function"
    ) {
      return null;
    }

    const stops = tier === 5 ? PIP_STOPS.gold : tier === 4 ? PIP_STOPS.purple : PIP_STOPS.white;
    const side = PIP_SIDE * SCALE_96;
    const half = side / 2;
    const radius = side * 0.12;
    const cx = PIP_X * SCALE_96;

    for (let i = 0; i < tier; i++) {
      const cy = (PIP_FIRST_Y + i * PIP_STEP) * SCALE_96;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      // CSS `conic-gradient(from 180deg, ...)` starts at 6 o'clock (+PI/2 in Canvas 2D) clockwise.
      const grad = ctx.createConicGradient(Math.PI / 2, 0, 0);
      for (const [stop, color] of stops) grad.addColorStop(stop, color);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(-half, -half, side, side, radius);
      ctx.fill();
      ctx.restore();
    }

    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/**
 * Pre-renders the 4 static TierPips overlays (tiers 2–5) once into cached PNG data URLs,
 * replacing up to 6 DOM nodes and 5 `rotate(45deg)` paint-property transform nodes per tile.
 */
export function useBakedTierPips(tier: number): string | undefined {
  const hydrated = useHydrated();
  if (!hydrated || tier < 2 || tier > 5) return undefined;
  let cached = bakedPipsCache.get(tier);
  if (cached === undefined) {
    cached = bakeTierPips(tier);
    bakedPipsCache.set(tier, cached);
  }
  return cached ?? undefined;
}
