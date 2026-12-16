"use client";

import { useSyncExternalStore } from "react";
import { CRAFT_FILL, CRAFT_GLYPHS } from "@/components/craft-glyph-paths";
import { noopSubscribe } from "@/lib/value-store";
import { createIdleQueue } from "@/lib/when-idle";

/** Baked raster size for TierPips (2× of the 96-unit Bungie icon grid) for crisp Retina tiles. */
const PIPS_BAKED_SIZE = 192;
const PIPS_SCALE_96 = PIPS_BAKED_SIZE / 96;

/** Crafted / enhanced glyph geometry on the 96-unit grid (bottom-right corner). */
export const CRAFT_GLYPH_SIZE = { crafted: 14.7, enhanced: 17 } as const;
export const CRAFT_GLYPH_X = 96 - 12.5;
export const CRAFT_GLYPH_Y = 80.5;
const MAX_CRAFT_CACHE_ENTRIES = 24;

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
 * Checks whether `actual` matches `expected` byte-for-byte. Used to detect browsers
 * (Firefox resistFingerprinting, LibreWolf, Tor, Mullvad) that blank or add noise to
 * canvas readback / encoding so we fall back cleanly to CSS/SVG overlays.
 */
export function pixelsMatchExact(
  actual: Uint8ClampedArray,
  expected: readonly number[],
): boolean {
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) return false;
  }
  return true;
}

const PROBE_PIXELS = [
  17, 133, 211, 255,
  240, 42, 99, 255,
  0, 0, 0, 0,
  255, 255, 255, 255,
] as const;

let readbackProbe: Promise<boolean> | null = null;

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    } catch {
      resolve(null);
    }
  });
}

async function decodeImageUrl(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

/**
 * Encodes `canvas` to a short `blob:` PNG URL and pre-decodes it before returning, so
 * swapping a tile from CSS fallback to `<img>` never blanks for a frame. Revokes the blob
 * if decoding fails.
 */
async function canvasToDecodedBlobUrl(canvas: HTMLCanvasElement): Promise<string | null> {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const blob = await canvasToBlob(canvas);
  if (!blob) return null;
  const blobUrl = URL.createObjectURL(blob);
  try {
    await decodeImageUrl(blobUrl);
    return blobUrl;
  } catch {
    URL.revokeObjectURL(blobUrl);
    return null;
  }
}

/**
 * One-time probe confirming both `getImageData` and `toBlob` round-trip known RGBA pixels
 * without fingerprinting tampering.
 */
function isCanvasReadbackTrusted(): Promise<boolean> {
  if (readbackProbe) return readbackProbe;
  readbackProbe = (async () => {
    if (typeof document === "undefined") return false;
    try {
      const c = document.createElement("canvas");
      c.width = 2;
      c.height = 2;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return false;
      const src = ctx.createImageData(2, 2);
      src.data.set(PROBE_PIXELS);
      ctx.putImageData(src, 0, 0);
      if (!pixelsMatchExact(ctx.getImageData(0, 0, 2, 2).data, PROBE_PIXELS)) return false;

      // Also verify PNG encoding (`toBlob`) is untampered.
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
      const blob = await canvasToBlob(c);
      if (!blob) return false;
      const blobUrl = URL.createObjectURL(blob);
      try {
        const img = await decodeImageUrl(blobUrl);
        ctx.clearRect(0, 0, 2, 2);
        ctx.drawImage(img, 0, 0);
        return pixelsMatchExact(ctx.getImageData(0, 0, 2, 2).data, PROBE_PIXELS);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    } catch {
      return false;
    }
  })();
  return readbackProbe;
}

const bakeQueue = createIdleQueue({ sliceMs: 6, timeoutMs: 200 });

interface OverlayStore {
  useValue(key: string | null): string | undefined;
}

/**
 * Per-key async store backed by pre-decoded `blob:` URLs, with a memoized `subscribe`
 * function per key so `useSyncExternalStore` never churns subscriptions on re-render.
 */
function createOverlayStore(
  bake: (key: string) => Promise<string | null>,
  maxEntries?: number,
): OverlayStore {
  const cache = new Map<string, string | null>();
  const listeners = new Map<string, Set<() => void>>();
  const subscribers = new Map<string, (onStoreChange: () => void) => () => void>();
  const inFlight = new Set<string>();
  const emptySnapshot = () => undefined;

  const notify = (key: string) => {
    const set = listeners.get(key);
    if (!set) return;
    for (const fn of set) fn();
  };

  const evictIfNeeded = () => {
    if (!maxEntries) return;
    for (const [k, url] of cache) {
      if (cache.size <= maxEntries) break;
      if (listeners.has(k)) continue; // keep keys currently mounted on screen
      cache.delete(k);
      subscribers.delete(k);
      if (url) URL.revokeObjectURL(url);
    }
  };

  const ensure = (key: string) => {
    if (typeof document === "undefined" || cache.has(key) || inFlight.has(key)) return;
    inFlight.add(key);
    void isCanvasReadbackTrusted()
      .then((trusted) => (trusted ? bake(key) : null))
      .catch(() => null)
      .then((url) => {
        cache.set(key, url);
        inFlight.delete(key);
        evictIfNeeded();
        notify(key);
        if (!maxEntries) subscribers.delete(key);
      });
  };

  const getSubscriber = (key: string) => {
    let sub = subscribers.get(key);
    if (!sub) {
      sub = (onStoreChange: () => void) => {
        let set = listeners.get(key);
        if (!set) listeners.set(key, (set = new Set()));
        set.add(onStoreChange);
        ensure(key);
        return () => {
          set.delete(onStoreChange);
          if (set.size === 0) {
            listeners.delete(key);
            if (!cache.has(key)) subscribers.delete(key);
          }
        };
      };
      subscribers.set(key, sub);
    }
    return sub;
  };

  return {
    useValue(key: string | null): string | undefined {
      // Unbounded stores never evict: once baked, the entry is immutable so mounting or
      // unmounting tiles during scroll needs no listener registration.
      const settled = key !== null && !maxEntries && cache.has(key);
      return useSyncExternalStore(
        key === null || settled ? noopSubscribe : getSubscriber(key),
        () => (key === null ? undefined : (cache.get(key) ?? undefined)),
        emptySnapshot,
      );
    },
  };
}

/**
 * Watermark store: converts each unique Bungie watermark PNG (~30–45 season PNGs total)
 * at its native 96×96 resolution via `luminanceToWhiteAlpha` into a pre-decoded `blob:`
 * URL. Keeping the native 96×96 bitmap + CSS fade strip matches CSS `mask-mode: luminance`
 * to <= 1/255 channel diff across every tile size while eliminating per-tile GPU masks.
 */
const watermarkStore = createOverlayStore(
  (url) =>
    new Promise<string | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        void bakeQueue
          .run(() => {
            const w = img.naturalWidth || 96;
            const h = img.naturalHeight || 96;
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) return null;
            ctx.drawImage(img, 0, 0, w, h);
            const imageData = ctx.getImageData(0, 0, w, h);
            luminanceToWhiteAlpha(imageData.data);
            ctx.putImageData(imageData, 0, 0);
            return canvas;
          })
          .then((canvas) => (canvas ? canvasToDecodedBlobUrl(canvas) : null))
          .then(resolve, () => resolve(null));
      };
      img.onerror = () => resolve(null);
      img.src = url;
    }),
);

export function useBakedWatermark(url: string): string | undefined {
  return watermarkStore.useValue(url);
}

/**
 * Crafted / enhanced glyph store: bakes the exact SVG + constant 2 CSS px `drop-shadow`
 * at exact `displayPx * dpr` into a pre-decoded `blob:` URL, matching the live SVG filter
 * to <= 1/255 channel diff at every tile size (Large 58px, Medium 50px, Small 42px, phone).
 */
function craftSvgDataUrl(kind: CraftKind): string {
  const glyph = CRAFT_GLYPHS[kind];
  const scale = CRAFT_GLYPH_SIZE[kind] / Math.max(glyph.width, glyph.height);
  const w = glyph.width * scale;
  const h = glyph.height * scale;
  const x = CRAFT_GLYPH_X - w / 2;
  const y = CRAFT_GLYPH_Y - h / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">` +
    `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${glyph.width} ${glyph.height}" fill="${CRAFT_FILL}">` +
    glyph.paths.map((d) => `<path d="${d}"/>`).join("") +
    `</svg></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const craftStore = createOverlayStore(async (key) => {
  const [kind, sizeStr, dprStr] = key.split(":") as [CraftKind, string, string];
  const cssSize = Number(sizeStr);
  const dpr = Number(dprStr);
  const px = Math.round(cssSize * dpr);
  if (!(px > 0)) return null;

  const svgImg = await decodeImageUrl(craftSvgDataUrl(kind));
  const canvas = await bakeQueue.run(() => {
    const c = document.createElement("canvas");
    c.width = px;
    c.height = px;
    const ctx = c.getContext("2d");
    // Require native CanvasRenderingContext2D.filter so the blur matches CSS drop-shadow exactly.
    if (!ctx || !("filter" in ctx)) return null;
    ctx.filter = `drop-shadow(0 0 ${2 * dpr}px rgb(219 100 75 / 0.75))`;
    ctx.drawImage(svgImg, 0, 0, px, px);
    return c;
  });
  return canvas ? canvasToDecodedBlobUrl(canvas) : null;
}, MAX_CRAFT_CACHE_ENTRIES);

export function useBakedCraftOverlay(kind: CraftKind, displaySizePx = 58): string | undefined {
  const dpr = typeof window !== "undefined" ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 0;
  const key = dpr > 0 ? `${kind}:${Math.round(displaySizePx)}:${dpr}` : null;
  return craftStore.useValue(key);
}

/**
 * TierPips store: pre-renders the 4 static pip layouts (tiers 2–5) once into pre-decoded
 * 192×192 `blob:` PNGs, eliminating up to 5 `rotate(45deg)` paint-property transform nodes
 * and 6 DOM nodes per tile.
 */
const tierPipsStore = createOverlayStore(async (tierStr) => {
  const tier = Number(tierStr);
  const canvas = await bakeQueue.run(() => {
    const c = document.createElement("canvas");
    c.width = PIPS_BAKED_SIZE;
    c.height = PIPS_BAKED_SIZE;
    const ctx = c.getContext("2d");
    if (
      !ctx ||
      typeof ctx.createConicGradient !== "function" ||
      typeof ctx.roundRect !== "function"
    ) {
      return null;
    }

    const stops = tier === 5 ? PIP_STOPS.gold : tier === 4 ? PIP_STOPS.purple : PIP_STOPS.white;
    const side = PIP_SIDE * PIPS_SCALE_96;
    const half = side / 2;
    const radius = side * 0.12;
    const cx = PIP_X * PIPS_SCALE_96;

    for (let i = 0; i < tier; i++) {
      const cy = (PIP_FIRST_Y + i * PIP_STEP) * PIPS_SCALE_96;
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
    return c;
  });
  return canvas ? canvasToDecodedBlobUrl(canvas) : null;
});

export function useBakedTierPips(tier: number): string | undefined {
  return tierPipsStore.useValue(tier >= 2 && tier <= 5 ? String(tier) : null);
}
