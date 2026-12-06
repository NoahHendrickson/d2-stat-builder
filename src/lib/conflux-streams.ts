/**
 * The loader's animation: the Conflux mark stays whole while light streams out of it
 * without end. Every stream keeps sending copies of itself outward, away from the centre,
 * speeding up and dissolving as they go.
 */

/** The Conflux mark (src/app/icon.svg) on its 16×16 grid; E is the dimmest teal, D white. */
export const CONFLUX_MARK = [
  ".......E........",
  ".......E.E......",
  ".......E.E......",
  ".....E.B.E......",
  "...E.E.B.E......",
  "...E.EEAEE.E....",
  "...E.B.A.B.E....",
  "..EEBAADAABE....",
  "...E.ADDDA.E....",
  "EBBAADDDDDAAB...",
  "...E.ADDDA.E....",
  "...EBAADAABEEEE.",
  "...E.B.A.B.E....",
  ".....E.A.E.E....",
  ".....E.B...E....",
  ".......B...E....",
] as const;

/** Shade ranks, dim to bright; 0 is an empty pixel. */
const RANK: Record<string, number> = { E: 1, B: 2, A: 3, D: 4 };
/** RGB for each rank (index 0 unused). */
export const SHADE_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [0x2a, 0x93, 0xad],
  [0x5f, 0xd6, 0xe8],
  [0xb4, 0xf3, 0xf9],
  [0xff, 0xff, 0xff],
];

/** The canvas is 36×36 art pixels: the mark in the middle, with room for the beams. */
export const STREAMS_GRID = 36;
/** Frames are stepped, like a GIF. */
export const STREAMS_FPS = 24;

const OX = 10;
const OY = 9;
/** The core's centre on the mark's grid. */
const CX = 7;
const CY = 9;
/** How far a copy travels before it is gone, in art pixels. */
const TRAVEL = 11;
/** Seconds a copy lives, from leaving its stream to gone. */
const LIFE = 1.1;
/** Each stream sends a copy every 0.55–0.95 s. */
const PERIOD = [0.55, 0.95] as const;

/** Seeded, so every loader draws the same beams and tests can replay frames. */
function rng(seed: number): () => number {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
/** A stable random number for (a, b): the same copy breaks up the same way every frame. */
const hash = (a: number, b: number) => rng(a * 7919 + b * 104729 + 17)();

type Stream = {
  /** Away from the centre. */
  dir: readonly [number, number];
  period: number;
  phase: number;
  px: { x: number; y: number; rank: number }[];
};

const lit = (x: number, y: number) => (CONFLUX_MARK[y]?.[x] ?? ".") !== ".";

/**
 * Splits the mark into half-streams. The core (the bright body within 2 of the centre) is
 * not a stream. Every other pixel belongs to its column if it runs vertically, else to its
 * row, and to the half on its side of the centre, which moves away from the centre.
 */
function buildStreams(): Stream[] {
  const r = rng(5);
  const streams = new Map<string, Stream>();
  CONFLUX_MARK.forEach((row, y) =>
    [...row].forEach((c, x) => {
      const rank = RANK[c];
      if (!rank) return;
      const dx = x - CX;
      const dy = y - CY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 2 && (c === "A" || c === "D")) return;
      const vrun = lit(x, y - 1) || lit(x, y + 1);
      const hrun = lit(x - 1, y) || lit(x + 1, y);
      const vertical = vrun && (!hrun || Math.abs(dy) >= Math.abs(dx));
      const dir: [number, number] = vertical ? [0, dy > 0 ? 1 : -1] : [dx > 0 ? 1 : -1, 0];
      const key = `${vertical ? `v${x}` : `h${y}`}${dir.join()}`;
      let stream = streams.get(key);
      if (!stream) {
        const period = PERIOD[0] + r() * (PERIOD[1] - PERIOD[0]);
        stream = { dir, period, phase: r() * period, px: [] };
        streams.set(key, stream);
      }
      stream.px.push({ x, y, rank });
    }),
  );
  return [...streams.values()];
}

const STREAMS = buildStreams();
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Paints frame `tick` into `ranks` (STREAMS_GRID² shade ranks, row-major, 0 = empty).
 * The mark is always drawn whole; a beam pixel only shows where it is brighter. Copies
 * start leaving at tick 0, so frame 0 is the mark alone.
 */
export function paintStreams(ranks: Uint8Array, tick: number): void {
  ranks.fill(0);
  const put = (x: number, y: number, rank: number) => {
    const gx = Math.round(x) + OX;
    const gy = Math.round(y) + OY;
    if (gx < 0 || gy < 0 || gx >= STREAMS_GRID || gy >= STREAMS_GRID) return;
    const i = gy * STREAMS_GRID + gx;
    if (rank > ranks[i]) ranks[i] = rank;
  };
  CONFLUX_MARK.forEach((row, y) => [...row].forEach((c, x) => RANK[c] && put(x, y, RANK[c])));

  const time = tick / STREAMS_FPS;
  const noise = rng(tick * 977 + 1);
  STREAMS.forEach((s, si) => {
    // Every copy of this stream still in flight: born at phase + k·period, k ≥ 0.
    const newest = Math.floor((time - s.phase) / s.period);
    for (let k = newest; k >= 0 && time - (s.phase + k * s.period) < LIFE; k--) {
      const age = (time - (s.phase + k * s.period)) / LIFE;
      const d = TRAVEL * age * age; // speeding up on the way out
      if (d < 0.5) continue; // still on top of the mark
      // Past a few pixels from home, a growing share of the copy's pixels drop out.
      const fade = clamp01((d - 1.5) / 9);
      s.px.forEach((p, pi) => {
        if (hash(si * 64 + pi, k) < fade) return;
        // A few pixels flicker a shade dimmer each frame, like dither noise.
        const shimmer = noise() < 0.06 ? 1 : 0;
        const x = p.x + s.dir[0] * d;
        const y = p.y + s.dir[1] * d;
        put(x, y, Math.max(1, p.rank - shimmer - (fade > 0.45 ? 1 : 0)));
        // A sparse dim trail on the path behind it.
        for (let j = 1; j <= 2; j++) {
          if (noise() < 0.12 * (1 - fade)) put(x - s.dir[0] * j, y - s.dir[1] * j, 1);
        }
      });
    }
  });
}
