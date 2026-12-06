import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CONFLUX_MARK, SHADE_RGB, STREAMS_FPS, STREAMS_GRID, paintStreams } from "./conflux-streams";

const hex = (rgb: readonly number[]) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
const RANK_OF = Object.fromEntries(SHADE_RGB.slice(1).map((rgb, i) => [hex(rgb), i + 1]));
const MARK_RANK: Record<string, number> = { E: 1, B: 2, A: 3, D: 4 };

test("the loader's mark is the shipped icon", () => {
  const svg = readFileSync(join(process.cwd(), "src/app/icon.svg"), "utf8");
  const grid = Array.from({ length: 16 }, () => Array(16).fill("."));
  const letter = ["", "E", "B", "A", "D"];
  for (const [, x, y, w, fill] of svg.matchAll(
    /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="1" fill="(#[0-9A-F]{6})"\/>/g,
  )) {
    for (let i = 0; i < Number(w); i++) grid[Number(y)][Number(x) + i] = letter[RANK_OF[fill]];
  }
  expect(grid.map((row) => row.join(""))).toEqual([...CONFLUX_MARK]);
});

test("the mark stays whole in every frame for 8 seconds", () => {
  const ranks = new Uint8Array(STREAMS_GRID * STREAMS_GRID);
  const at = (x: number, y: number) => ranks[(y + 9) * STREAMS_GRID + x + 10];
  for (let tick = 0; tick < STREAMS_FPS * 8; tick++) {
    paintStreams(ranks, tick);
    CONFLUX_MARK.forEach((row, y) =>
      [...row].forEach((c, x) => {
        if (MARK_RANK[c]) expect(at(x, y), `tick ${tick} (${x},${y})`).toBeGreaterThanOrEqual(MARK_RANK[c]);
      }),
    );
  }
});

test("the first frame is just the mark, so reduced motion shows it still", () => {
  const ranks = new Uint8Array(STREAMS_GRID * STREAMS_GRID);
  paintStreams(ranks, 0);
  const lit = CONFLUX_MARK.join("").replaceAll(".", "").length;
  expect(ranks.filter(Boolean).length).toBe(lit);
});

test("streams move: some frame draws pixels off the mark", () => {
  const ranks = new Uint8Array(STREAMS_GRID * STREAMS_GRID);
  const lit = CONFLUX_MARK.join("").replaceAll(".", "").length;
  let moved = false;
  for (let tick = 0; tick < STREAMS_FPS * 4 && !moved; tick++) {
    paintStreams(ranks, tick);
    moved = ranks.filter(Boolean).length > lit;
  }
  expect(moved).toBe(true);
});
