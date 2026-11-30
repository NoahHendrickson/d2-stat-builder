import { describe, expect, test } from "vitest";
import type { Manifest } from "../manifest/load";
import { DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { SLOT_BUCKETS } from "../armory/stats";
import {
  loadoutFashion,
  normalizeModsByBucket,
  parseModsByBucket,
  slotFashionOf,
  withSlotFashion,
} from "./fashion";

const HELMET = SLOT_BUCKETS.helmet;
const CHEST = SLOT_BUCKETS.chest;
const GHOST_BUCKET = 4023194814;

const ORN_A = 101;
const ORN_B = 102;
const SHADER_A = 201;
const SHADER_B = 202;
const MOD = 301;
const UNKNOWN = 999;

const categories: Record<number, string> = {
  [ORN_A]: "armor_skins_hunter_head",
  [ORN_B]: "armor_skins_hunter_head",
  [SHADER_A]: "shader",
  [SHADER_B]: "shader",
  [MOD]: "enhancements.v2_head",
  [DEFAULT_SHADER_HASH]: "shader",
};
const manifest = {
  def: (_table: string, hash: number | null | undefined) =>
    hash != null && categories[hash] ? { plug: { plugCategoryIdentifier: categories[hash] } } : undefined,
} as unknown as Manifest;

test("a bucket's list reads as the first ornament and the first shader", () => {
  expect(slotFashionOf(manifest, [MOD, SHADER_A, ORN_A, ORN_B, SHADER_B])).toEqual({
    ornament: ORN_A,
    shader: SHADER_A,
  });
  expect(slotFashionOf(manifest, [])).toEqual({});
});

test("loadoutFashion reads by slot, skipping plugs that are neither kind", () => {
  expect(loadoutFashion(manifest, { [HELMET]: [SHADER_A, ORN_A], [CHEST]: [DEFAULT_SHADER_HASH] })).toEqual({
    helmet: { ornament: ORN_A, shader: SHADER_A },
    chest: { shader: DEFAULT_SHADER_HASH },
  });
  expect(loadoutFashion(manifest, undefined)).toEqual({});
  expect(loadoutFashion(manifest, { [HELMET]: [MOD] })).toEqual({});
});

describe("withSlotFashion", () => {
  test("writes one slot, ornament first, and clearing the last one drops the map", () => {
    const one = withSlotFashion(undefined, "helmet", { shader: SHADER_B, ornament: ORN_A });
    expect(one).toEqual({ [HELMET]: [ORN_A, SHADER_B] });
    const two = withSlotFashion(one, "chest", { ornament: ORN_B });
    expect(two).toEqual({ [HELMET]: [ORN_A, SHADER_B], [CHEST]: [ORN_B] });
    expect(withSlotFashion(two, "chest", undefined)).toEqual({ [HELMET]: [ORN_A, SHADER_B] });
    expect(withSlotFashion(one, "helmet", {})).toBeUndefined();
  });

  test("other slots are copied as they are, even plugs this manifest can't read", () => {
    expect(withSlotFashion({ [CHEST]: [UNKNOWN] }, "helmet", { shader: SHADER_A })).toEqual({
      [CHEST]: [UNKNOWN],
      [HELMET]: [SHADER_A],
    });
  });
});

describe("parseModsByBucket (stored rows)", () => {
  test("armor buckets with up to two plugs once repeats are dropped", () => {
    expect(parseModsByBucket({ [HELMET]: [11, 22, 11], [CHEST]: [33] })).toEqual({ [HELMET]: [11, 22], [CHEST]: [33] });
  });

  test("empty lists and an empty map are dropped", () => {
    expect(parseModsByBucket({})).toBeUndefined();
    expect(parseModsByBucket({ [HELMET]: [] })).toBeUndefined();
    expect(parseModsByBucket({ [HELMET]: [], [CHEST]: [5] })).toEqual({ [CHEST]: [5] });
  });

  test("a bucket that isn't armor, more than two plugs, or junk is malformed", () => {
    for (const bad of [{ [GHOST_BUCKET]: [1] }, { [HELMET]: [1, 2, 3] }, { [HELMET]: [1.5] }, { [HELMET]: "1" }, { abc: [1] }, [1, 2], 5, null]) {
      expect(parseModsByBucket(bad)).toBeNull();
    }
  });
});

describe("normalizeModsByBucket (a DIM import)", () => {
  test("keeps armor buckets and the first plug of each kind", () => {
    expect(
      normalizeModsByBucket(manifest, {
        [HELMET]: [ORN_A, ORN_B, SHADER_A, SHADER_B, MOD],
        [GHOST_BUCKET]: [SHADER_A],
        [CHEST]: [MOD, "x", 1.5],
        junk: [SHADER_A],
      }),
    ).toEqual({ [HELMET]: [ORN_A, SHADER_A] });
  });

  test("anything that isn't a bucket map is nothing", () => {
    for (const raw of [undefined, null, [], 5, "x", {}, { [HELMET]: "x" }]) {
      expect(normalizeModsByBucket(manifest, raw)).toBeUndefined();
    }
  });
});

describe("isFashionOnly and copyOutfit", () => {
  test("an outfit has fashion and nothing else", async () => {
    const { isFashionOnly } = await import("./fashion");
    const base = { equipped: [], unequipped: [], parameters: { mods: [] as number[] } };
    expect(isFashionOnly({ ...base, parameters: { mods: [], modsByBucket: { [HELMET]: [SHADER_A] } } })).toBe(true);
    expect(isFashionOnly(base)).toBe(false);
    expect(isFashionOnly({ ...base, equipped: [{}], parameters: { mods: [], modsByBucket: { [HELMET]: [1] } } })).toBe(false);
    expect(isFashionOnly({ ...base, parameters: { mods: [5], modsByBucket: { [HELMET]: [1] } } })).toBe(false);
  });

  test("copies picks, keeps unset slots, leaves out an ornament the piece can't take", async () => {
    const { copyOutfit } = await import("./fashion");
    // Only ORN_A fits the helmet; the shader socket takes anything (the fit check reads the plug set).
    const plugSets: Record<number, number[]> = { 1: [ORN_A], 2: [SHADER_A, SHADER_B] };
    const fitManifest = {
      def: (table: string, hash: number) =>
        table === "DestinyPlugSetDefinition"
          ? plugSets[hash] && { reusablePlugItems: plugSets[hash].map((plugItemHash) => ({ plugItemHash })) }
          : manifest.def("DestinyInventoryItemDefinition", hash),
    } as unknown as Manifest;
    const helmet = {
      itemHash: 7,
      name: "Helm",
      cosmeticSockets: {
        ornament: { index: 10, plugSetHash: 1, emptyPlugHash: 702981643 },
        shader: { index: 4, plugSetHash: 2, emptyPlugHash: DEFAULT_SHADER_HASH },
      },
    };
    const { modsByBucket, leftOut } = copyOutfit(
      fitManifest,
      { [HELMET]: [ORN_A, SHADER_A], [CHEST]: [SHADER_A] },
      { [HELMET]: [ORN_B, SHADER_B], [CHEST]: [ORN_A] },
      (slot) => (slot === "helmet" ? helmet : undefined),
    );
    // The helmet keeps its ornament (ORN_B doesn't fit) and takes the outfit's shader. The
    // loadout has no chest piece, so the chest takes the pick: Equip dresses what's worn there.
    expect(modsByBucket).toEqual({ [HELMET]: [ORN_A, SHADER_B], [CHEST]: [ORN_A, SHADER_A] });
    expect(leftOut).toEqual([{ slot: "helmet", hash: ORN_B, pieceName: "Helm" }]);
  });
});
