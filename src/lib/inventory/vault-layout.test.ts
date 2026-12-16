import { expect, test } from "vitest";
import { BUCKETS } from "./buckets";
import type { InventoryItem } from "./build";
import {
  CAPTION_HEIGHT_PX,
  HEADING_HEIGHT_PX,
  layoutVault,
  lineOfItem,
  linesBetween,
  mountedLineIndices,
  nextVisibleSpan,
  DESKTOP_TILE_METRICS,
  phoneTileMetrics,
  type VaultBucket,
  type VaultTileLine,
} from "./vault-layout";
import type { ItemGroup } from "./view-settings";

const item = (key: string): InventoryItem => ({
  key,
  instanceId: key,
  itemHash: 1,
  name: key,
  typeName: "Auto Rifle",
  itemType: 3,
  classType: 3,
  tierType: 5,
  bucketHash: BUCKETS.kinetic,
  quantity: 1,
  locked: false,
  masterworked: false,
  crafted: false,
  enhanced: false,
  deepsight: false,
  transferStatus: 0,
});

const group = (key: string, count: number): ItemGroup => ({
  key,
  items: Array.from({ length: count }, (_, i) => item(`${key}${i}`)),
});

const bucket = (groups: ItemGroup[], extra: Partial<VaultBucket> = {}): VaultBucket => ({
  key: "kinetic",
  label: "Kinetic",
  groupBy: "type",
  groups,
  stacked: true,
  markerWidth: () => 0,
  ...extra,
});

const tileLines = (buckets: VaultBucket[], width: number) =>
  layoutVault([{ heading: "Weapons", buckets }], width, DESKTOP_TILE_METRICS).lines.filter(
    (line): line is VaultTileLine => line.kind === "tiles",
  );

/** Each line as its cells' item counts, e.g. [[5], [3, 2]]. */
const shape = (lines: VaultTileLine[]) => lines.map((line) => line.cells.map((cell) => cell.items.length));

test("an unmeasured pane has no lines", () => {
  expect(layoutVault([{ heading: "Weapons", buckets: [bucket([group("a", 3)])] }], 0, DESKTOP_TILE_METRICS)).toEqual({
    lines: [],
    height: 0,
  });
});

test("a group wraps its tiles at the pane's edge", () => {
  // 60px tiles, 8px apart: five fit in 332px (5 * 68 - 8), six need 400.
  expect(shape(tileLines([bucket([group("a", 12)])], 332))).toEqual([[5], [5], [2]]);
  expect(shape(tileLines([bucket([group("a", 12)])], 399))).toEqual([[5], [5], [2]]);
  expect(shape(tileLines([bucket([group("a", 12)])], 400))).toEqual([[6], [6]]);
  // Narrower than a tile: still one per line rather than none.
  expect(shape(tileLines([bucket([group("a", 2)])], 40))).toEqual([[1], [1]]);
});

test("a marker takes its column on every line of the group, and draws on the first", () => {
  // 60px marker + 12px gap leaves 328px of a 400px pane: four tiles.
  const lines = tileLines([bucket([group("a", 6)], { markerWidth: () => 60 })], 400);
  expect(shape(lines)).toEqual([[4], [2]]);
  expect(lines.map((line) => line.cells[0]!.markerWidth)).toEqual([60, 60]);
  expect(lines.map((line) => line.cells[0]!.marker?.key)).toEqual(["a0", undefined]);
});

test("stacked groups get a line each; side by side they share lines that fit them", () => {
  const groups = [group("a", 2), group("b", 2), group("c", 2)];
  expect(shape(tileLines([bucket(groups)], 600))).toEqual([[2], [2], [2]]);

  // Each group is 128px; two and the 20px between them fit in 276, three need 424.
  const sideBySide = (width: number) => shape(tileLines([bucket(groups, { stacked: false, groupBy: "class" })], width));
  expect(sideBySide(424)).toEqual([[2, 2, 2]]);
  expect(sideBySide(423)).toEqual([[2, 2], [2]]);
  expect(sideBySide(276)).toEqual([[2, 2], [2]]);
  expect(sideBySide(275)).toEqual([[2], [2], [2]]);
});

test("a group too wide to share a line takes its own, between the small ones", () => {
  const lines = tileLines(
    [bucket([group("a", 1), group("big", 7), group("c", 1), group("d", 1)], { stacked: false, groupBy: "class" })],
    332,
  );
  expect(shape(lines)).toEqual([[1], [5], [2], [1, 1]]);
  expect(lines.map((line) => line.cells.map((cell) => cell.key))).toEqual([["a"], ["big"], ["big"], ["c", "d"]]);
});

test("lines stack with the bucket's padding and the gaps between and within groups", () => {
  const { lines, height } = layoutVault(
    [
      { heading: "Weapons", buckets: [bucket([group("a", 6), group("b", 1)]), bucket([], { key: "energy" })] },
      { heading: "Armor", buckets: [bucket([group("c", 1)], { key: "helmet" })] },
    ],
    332,
    DESKTOP_TILE_METRICS,
  );
  expect(lines.map((line) => [line.kind, line.top, line.height])).toEqual([
    ["heading", 0, HEADING_HEIGHT_PX],
    // 10px above the bucket's first line, 8px between a group's lines, 16px before
    // the next group, and 10px under the bucket's last line.
    ["tiles", 40, 10 + 76],
    ["tiles", 126, 8 + 76],
    ["tiles", 210, 16 + 76 + 10],
    // The empty bucket takes no space.
    ["heading", 312, HEADING_HEIGHT_PX],
    ["tiles", 352, 10 + 76 + 10],
  ]);
  expect(height).toBe(448);
  expect(lines.map((line) => line.key)).toEqual([
    "heading:Weapons",
    "kinetic:a:0",
    "kinetic:a:1",
    "kinetic:b:0",
    "heading:Armor",
    "helmet:c:0",
  ]);
});

test("every item is laid out exactly once at any width", () => {
  const groups = [group("a", 37), group("b", 1), group("c", 4), group("d", 90), group("e", 2)];
  const all = groups.flatMap((g) => g.items.map((i) => i.key));
  for (const stacked of [true, false]) {
    for (let width = 30; width <= 2400; width += 37) {
      const lines = tileLines([bucket(groups, { stacked, markerWidth: (g) => (g.key === "c" ? 0 : 24) })], width);
      const placed = lines.flatMap((line) => line.cells.flatMap((cell) => cell.items.map((i) => i.key)));
      expect(placed).toEqual(all);
      // Unique line keys, and offsets that run on from one line to the next.
      expect(new Set(lines.map((line) => line.key)).size).toBe(lines.length);
      lines.forEach((line, i) => i > 0 && expect(line.top).toBe(lines[i - 1]!.top + lines[i - 1]!.height));
    }
  }
});

test("linesBetween finds the lines overlapping a stretch of the list", () => {
  const { lines } = layoutVault([{ heading: "Weapons", buckets: [bucket([group("a", 50)])] }], 332, DESKTOP_TILE_METRICS);
  // heading 0–40, then lines at 40 (86 tall), 126, 210, 294, … (84 apart).
  expect(linesBetween(lines, 0, 40)).toEqual([0, 1]);
  expect(linesBetween(lines, 0, 41)).toEqual([0, 2]);
  expect(linesBetween(lines, 126, 210)).toEqual([2, 3]);
  expect(linesBetween(lines, 125, 211)).toEqual([1, 4]);
  expect(linesBetween(lines, -500, -100)).toEqual([0, 0]);
  expect(linesBetween(lines, 1e6, 2e6)).toEqual([lines.length, lines.length]);
  expect(linesBetween(lines, -100, 1e6)).toEqual([0, lines.length]);
});

test("nextVisibleSpan keeps the previous span when the mounted line slice is unchanged", () => {
  const { lines } = layoutVault([{ heading: "Weapons", buckets: [bucket([group("a", 12)])] }], 332, DESKTOP_TILE_METRICS);
  // heading 0–40, then 3 tile lines covering 40–304.
  const below: readonly [number, number] = [-1000, -400];
  expect(nextVisibleSpan(lines, below, -800, -200)).toBe(below);
  expect(nextVisibleSpan(lines, below, -600, 0)).toBe(below);

  // Entering the list mounts lines -> returns the new span.
  const entering = nextVisibleSpan(lines, below, -400, 200);
  expect(entering).toEqual([-400, 200]);

  // All 4 lines visible across multiple scroll steps -> reuses the exact tuple.
  const allVisible = nextVisibleSpan(lines, entering, -200, 400);
  expect(allVisible).toEqual([-200, 400]);
  expect(nextVisibleSpan(lines, allVisible, -100, 500)).toBe(allVisible);
  expect(nextVisibleSpan(lines, allVisible, 0, 600)).toBe(allVisible);

  // Scrolled completely past the bottom -> transitions once, then stays stable.
  const above = nextVisibleSpan(lines, allVisible, 400, 1000);
  expect(above).toEqual([400, 1000]);
  expect(nextVisibleSpan(lines, above, 600, 1200)).toBe(above);
  expect(nextVisibleSpan(lines, above, 1000, 1600)).toBe(above);

  // Wait for real section heights before deciding which tiles to mount.
  const initial: readonly [number, number] = [0, 0];
  expect(nextVisibleSpan([], initial, -400, 1200)).toBe(initial);
  expect(nextVisibleSpan(lines, initial, -400, 1200)).toEqual([-400, 1200]);
});

test("lineOfItem finds the line an item is on", () => {
  const { lines } = layoutVault([{ heading: "Weapons", buckets: [bucket([group("a", 12)])] }], 332, DESKTOP_TILE_METRICS);
  expect(lineOfItem(lines, "a0")).toBe(1);
  expect(lineOfItem(lines, "a11")).toBe(3);
  expect(lineOfItem(lines, "missing")).toBe(-1);
});

test("a section without a heading starts with its tiles, padded as asked", () => {
  const { lines, height } = layoutVault([{ buckets: [bucket([group("a", 3)])] }], 1000, DESKTOP_TILE_METRICS, 4);
  expect(lines.map((line) => line.kind)).toEqual(["tiles"]);
  const [line] = lines as VaultTileLine[];
  expect(line!.top).toBe(0);
  expect(line!.padTop).toBe(4);
  expect(height).toBe(4 + 76 + 4);
});

test("phone tiles fill the width in whole columns, at least six, never past 60px", () => {
  for (const width of [288, 328, 358, 398, 700]) {
    const m = phoneTileMetrics(width);
    expect(m.cols).toBeGreaterThanOrEqual(6);
    expect(m.tile).toBeLessThanOrEqual(60);
    expect(m.height).toBe(m.tile + 16);
    // A character slot row (equipped, a double gap, then cols - 1 tiles) fits the width…
    expect(m.cols * (m.tile + m.gap)).toBeLessThanOrEqual(width);
    // …with less than a column's worth to spare.
    expect(width - m.cols * (m.tile + m.gap)).toBeLessThan(m.cols + m.gap);
  }
  expect(phoneTileMetrics(358)).toMatchObject({ cols: 6, tile: 53, gap: 6 });
});

test("phone captions name the bucket and each group above its own lines", () => {
  const m = phoneTileMetrics(358);
  const labelled = (key: string, count: number) => ({ ...group(key, count), label: key.toUpperCase() });
  const { lines, height } = layoutVault(
    [{ heading: "Weapons", buckets: [bucket([labelled("a", 8), labelled("b", 2)], { captions: true })] }],
    358,
    m,
  );
  expect(lines.map((line) => (line.kind === "caption" ? `${line.level}:${line.label}:${line.count}` : line.kind))).toEqual([
    "heading",
    "bucket:Kinetic:10",
    "group:A:8",
    "tiles",
    "tiles",
    "group:B:2",
    "tiles",
  ]);
  const tiles = lines.filter((line): line is VaultTileLine => line.kind === "tiles");
  // Six to a line, groups never sharing one, no marker column.
  expect(shape(tiles)).toEqual([[6], [2], [2]]);
  expect(tiles.every((line) => line.cells.every((cell) => cell.markerWidth === 0))).toBe(true);
  // A group's first line sits right under its caption; the wrap keeps the tile gap.
  expect(tiles.map((line) => line.padTop)).toEqual([0, m.gap, 0]);
  // Lines stack without gaps or overlaps, and the bucket's padding closes it off.
  for (let i = 1; i < lines.length; i++) expect(lines[i]!.top).toBe(lines[i - 1]!.top + lines[i - 1]!.height);
  expect(height).toBe(
    HEADING_HEIGHT_PX + 3 * CAPTION_HEIGHT_PX + 3 * m.height + m.gap + 10,
  );
});

test("on phones, a bucket with nothing to name keeps its padding", () => {
  const m = phoneTileMetrics(358);
  const { lines } = layoutVault(
    [{ heading: "Other", buckets: [bucket([group("a", 3)], { label: undefined, captions: true })] }],
    358,
    m,
    4,
  );
  expect(lines.map((line) => line.kind)).toEqual(["heading", "tiles"]);
  expect((lines[1] as VaultTileLine).padTop).toBe(4);
});

test("mounted rows keep focus and drag anchors once each, in order, even with no visible rows", () => {
  expect(mountedLineIndices(3, 6, -1, -1)).toEqual([3, 4, 5]);
  expect(mountedLineIndices(3, 6, 4, 4)).toEqual([3, 4, 5]);
  expect(mountedLineIndices(3, 6, 8, 2)).toEqual([2, 3, 4, 5, 8]);
  expect(mountedLineIndices(3, 6, 1, 1)).toEqual([1, 3, 4, 5]);
  expect(mountedLineIndices(3, 6, 2, 0)).toEqual([0, 2, 3, 4, 5]);
  expect(mountedLineIndices(0, 0, 3, 0)).toEqual([0, 3]);
});
