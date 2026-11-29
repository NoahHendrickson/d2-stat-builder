import { describe, expect, test } from "vitest";
import type { Manifest } from "../manifest/load";
import {
  ARMOR_BUCKET_BY_SLOT,
  DEFAULT_ORNAMENT_HASH,
  DEFAULT_SHADER_HASH,
  fashionFits,
  fashionKindOf,
  hasFashion,
  kindIn,
  loadoutFashion,
  modsByBucketOf,
  normalizeModsByBucket,
  ornamentInsertHash,
  slotFashionOf,
  withSlotFashion,
  type FashionPiece,
} from "./fashion";

const HELMET = ARMOR_BUCKET_BY_SLOT.helmet;
const CHEST = ARMOR_BUCKET_BY_SLOT.chest;
const GHOST_BUCKET = 4023194814;

const ORN_A = 101;
const ORN_B = 102;
const EXOTIC_ORN = 103;
const SHADER_A = 201;
const SHADER_B = 202;
const MOD = 301;
const GLOW = 3807544519;
const ORNAMENT_SET = 9001;
const SHADER_SET = 9002;

const categories: Record<number, string> = {
  [ORN_A]: "armor_skins_hunter_head",
  [ORN_B]: "armor_skins_hunter_head",
  [EXOTIC_ORN]: "armor_skins_hunter_exotic_head",
  [SHADER_A]: "shader",
  [SHADER_B]: "shader",
  [MOD]: "enhancements.v2_head",
  [GLOW]: "armor_skins_empty",
  [DEFAULT_ORNAMENT_HASH]: "armor_skins_empty",
  [DEFAULT_SHADER_HASH]: "shader",
};
const plugSets: Record<number, number[]> = {
  [ORNAMENT_SET]: [DEFAULT_ORNAMENT_HASH, ORN_A, ORN_B],
  [SHADER_SET]: [DEFAULT_SHADER_HASH, SHADER_A, SHADER_B],
};
const manifest = {
  def: (table: string, hash: number | null | undefined) => {
    if (hash == null) return undefined;
    if (table === "DestinyPlugSetDefinition") {
      const items = plugSets[hash];
      return items && { reusablePlugItems: items.map((plugItemHash) => ({ plugItemHash })) };
    }
    const category = categories[hash];
    return category ? { plug: { plugCategoryIdentifier: category } } : undefined;
  },
} as unknown as Manifest;
const kindOf = kindIn(manifest);

const helmet: FashionPiece = {
  itemHash: 555,
  cosmeticSockets: {
    ornament: { index: 10, plugSetHash: ORNAMENT_SET, defaultPlugHash: DEFAULT_ORNAMENT_HASH },
    shader: { index: 4, plugSetHash: SHADER_SET, defaultPlugHash: DEFAULT_SHADER_HASH },
  },
};

describe("fashion kinds", () => {
  test("shaders by category, ornaments by armor_skins_, glows and mods are neither", () => {
    expect(fashionKindOf(SHADER_A, "shader")).toBe("shader");
    expect(fashionKindOf(ORN_A, "armor_skins_hunter_head")).toBe("ornament");
    expect(fashionKindOf(DEFAULT_ORNAMENT_HASH, "armor_skins_empty")).toBe("ornament");
    expect(fashionKindOf(GLOW, "armor_skins_empty")).toBeUndefined();
    expect(fashionKindOf(MOD, "enhancements.v2_head")).toBeUndefined();
    expect(fashionKindOf(MOD, undefined)).toBeUndefined();
  });

  test("a bucket's list reads as the first ornament and the first shader", () => {
    expect(slotFashionOf([MOD, SHADER_A, ORN_A, ORN_B, SHADER_B], kindOf)).toEqual({
      ornament: ORN_A,
      shader: SHADER_A,
    });
    expect(slotFashionOf([], kindOf)).toEqual({});
  });
});

describe("modsByBucket by slot", () => {
  test("reads by slot and writes back, ornament first", () => {
    const stored = { [HELMET]: [SHADER_A, ORN_A], [CHEST]: [DEFAULT_SHADER_HASH] };
    const fashion = loadoutFashion(stored, kindOf);
    expect(fashion).toEqual({
      helmet: { ornament: ORN_A, shader: SHADER_A },
      chest: { shader: DEFAULT_SHADER_HASH },
    });
    expect(modsByBucketOf(fashion)).toEqual({
      [HELMET]: [ORN_A, SHADER_A],
      [CHEST]: [DEFAULT_SHADER_HASH],
    });
  });

  test("no stored fashion reads as nothing, and writes back as undefined", () => {
    expect(loadoutFashion(undefined, kindOf)).toEqual({});
    expect(loadoutFashion({ [HELMET]: [MOD] }, kindOf)).toEqual({});
    expect(modsByBucketOf({})).toBeUndefined();
    expect(modsByBucketOf({ helmet: {} })).toBeUndefined();
  });

  test("withSlotFashion replaces one slot and clearing the last one drops the map", () => {
    const one = withSlotFashion(undefined, "helmet", { shader: SHADER_B }, kindOf);
    expect(one).toEqual({ [HELMET]: [SHADER_B] });
    const two = withSlotFashion(one, "chest", { ornament: ORN_A }, kindOf);
    expect(two).toEqual({ [HELMET]: [SHADER_B], [CHEST]: [ORN_A] });
    expect(withSlotFashion(two, "chest", undefined, kindOf)).toEqual({ [HELMET]: [SHADER_B] });
    expect(withSlotFashion(one, "helmet", {}, kindOf)).toBeUndefined();
  });

  test("hasFashion", () => {
    expect(hasFashion(undefined)).toBe(false);
    expect(hasFashion({})).toBe(false);
    expect(hasFashion({ [HELMET]: [] })).toBe(false);
    expect(hasFashion({ [HELMET]: [ORN_A] })).toBe(true);
  });
});

describe("normalizeModsByBucket (a DIM import)", () => {
  test("keeps armor buckets and the first plug of each kind", () => {
    expect(
      normalizeModsByBucket(
        {
          [HELMET]: [ORN_A, ORN_B, SHADER_A, SHADER_B, MOD],
          [GHOST_BUCKET]: [SHADER_A],
          [CHEST]: [MOD, "x", 1.5],
          junk: [SHADER_A],
        },
        kindOf,
      ),
    ).toEqual({ [HELMET]: [ORN_A, SHADER_A] });
  });

  test("anything that isn't a bucket map is nothing", () => {
    for (const raw of [undefined, null, [], 5, "x", {}, { [HELMET]: "x" }]) {
      expect(normalizeModsByBucket(raw, kindOf)).toBeUndefined();
    }
  });
});

describe("fashionFits", () => {
  test("a plug the socket's plug set lists fits, and so do the defaults", () => {
    expect(fashionFits(manifest, helmet, ORN_A)).toBe(true);
    expect(fashionFits(manifest, helmet, SHADER_B)).toBe(true);
    expect(fashionFits(manifest, helmet, DEFAULT_ORNAMENT_HASH)).toBe(true);
    expect(fashionFits(manifest, helmet, DEFAULT_SHADER_HASH)).toBe(true);
  });

  test("an ornament the list doesn't have (another exotic's, another class's) doesn't fit", () => {
    expect(fashionFits(manifest, helmet, EXOTIC_ORN)).toBe(false);
    expect(fashionFits(manifest, helmet, MOD)).toBe(false);
  });

  test("a piece without the socket takes nothing of that kind", () => {
    const shaderOnly: FashionPiece = { itemHash: 1, cosmeticSockets: { shader: helmet.cosmeticSockets!.shader } };
    expect(fashionFits(manifest, shaderOnly, ORN_A)).toBe(false);
    expect(fashionFits(manifest, shaderOnly, DEFAULT_ORNAMENT_HASH)).toBe(false);
    expect(fashionFits(manifest, shaderOnly, SHADER_A)).toBe(true);
    expect(fashionFits(manifest, { itemHash: 1 }, SHADER_A)).toBe(false);
  });
});

test("a transmog ornament of the piece itself is sent as the default ornament", () => {
  expect(ornamentInsertHash(helmet, ORN_A)).toBe(ORN_A);
  expect(ornamentInsertHash(helmet, helmet.itemHash)).toBe(DEFAULT_ORNAMENT_HASH);
  expect(ornamentInsertHash({ itemHash: 7 }, 7)).toBe(DEFAULT_ORNAMENT_HASH);
});
