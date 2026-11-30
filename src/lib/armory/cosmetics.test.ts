import { describe, expect, test } from "vitest";
import type { Manifest } from "../manifest/load";
import {
  DEFAULT_ORNAMENT_HASH,
  DEFAULT_SHADER_HASH,
  cosmeticFits,
  cosmeticKindOf,
  isDefaultCosmetic,
  cosmeticPlugFor,
  type CosmeticPiece,
} from "./cosmetics";

const ORN = 101;
const EXOTIC_ORN = 103;
const SHADER = 201;
const MOD = 301;
const GLOW = 3807544519;
const ORNAMENT_SET = 9001;
const SHADER_SET = 9002;

const categories: Record<number, string> = {
  [ORN]: "armor_skins_hunter_head",
  [EXOTIC_ORN]: "armor_skins_hunter_exotic_head",
  [SHADER]: "shader",
  [MOD]: "enhancements.v2_head",
  [DEFAULT_ORNAMENT_HASH]: "armor_skins_empty",
  [DEFAULT_SHADER_HASH]: "shader",
};
const plugSets: Record<number, number[]> = {
  [ORNAMENT_SET]: [DEFAULT_ORNAMENT_HASH, ORN],
  [SHADER_SET]: [DEFAULT_SHADER_HASH, SHADER],
};
const manifest = {
  def: (table: string, hash: number | null | undefined) => {
    if (hash == null) return undefined;
    if (table === "DestinyPlugSetDefinition") {
      return plugSets[hash] && { reusablePlugItems: plugSets[hash].map((plugItemHash) => ({ plugItemHash })) };
    }
    return categories[hash] ? { plug: { plugCategoryIdentifier: categories[hash] } } : undefined;
  },
} as unknown as Manifest;

const helmet: CosmeticPiece = {
  itemHash: 555,
  cosmeticSockets: {
    ornament: { index: 10, plugSetHash: ORNAMENT_SET, emptyPlugHash: DEFAULT_ORNAMENT_HASH },
    shader: { index: 4, plugSetHash: SHADER_SET, emptyPlugHash: DEFAULT_SHADER_HASH },
  },
};

test("shaders by category, ornaments by armor_skins_, glows and mods are neither", () => {
  expect(cosmeticKindOf(SHADER, "shader")).toBe("shader");
  expect(cosmeticKindOf(ORN, "armor_skins_hunter_head")).toBe("ornament");
  expect(cosmeticKindOf(DEFAULT_ORNAMENT_HASH, "armor_skins_empty")).toBe("ornament");
  expect(cosmeticKindOf(GLOW, "armor_skins_empty")).toBeUndefined();
  expect(cosmeticKindOf(MOD, "enhancements.v2_head")).toBeUndefined();
  expect(cosmeticKindOf(MOD, undefined)).toBeUndefined();
});

test("the defaults DIM knows, armor and weapon, are all defaults", () => {
  for (const hash of [DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH, 2931483505, 1959648454]) {
    expect(isDefaultCosmetic(hash)).toBe(true);
  }
  expect(isDefaultCosmetic(ORN)).toBe(false);
});

describe("cosmeticFits", () => {
  test("a plug the socket's plug set lists fits, and so does the socket's default", () => {
    expect(cosmeticFits(manifest, helmet, ORN)).toBe(true);
    expect(cosmeticFits(manifest, helmet, SHADER)).toBe(true);
    expect(cosmeticFits(manifest, helmet, DEFAULT_ORNAMENT_HASH)).toBe(true);
    expect(cosmeticFits(manifest, helmet, DEFAULT_SHADER_HASH)).toBe(true);
  });

  test("an ornament the list doesn't have (an exotic's, another class's) doesn't fit", () => {
    expect(cosmeticFits(manifest, helmet, EXOTIC_ORN)).toBe(false);
    expect(cosmeticFits(manifest, helmet, MOD)).toBe(false);
  });

  test("a piece without the socket takes nothing of that kind", () => {
    const shaderOnly: CosmeticPiece = { itemHash: 1, cosmeticSockets: { shader: helmet.cosmeticSockets!.shader } };
    expect(cosmeticFits(manifest, shaderOnly, ORN)).toBe(false);
    expect(cosmeticFits(manifest, shaderOnly, DEFAULT_ORNAMENT_HASH)).toBe(false);
    expect(cosmeticFits(manifest, shaderOnly, SHADER)).toBe(true);
    expect(cosmeticFits(manifest, { itemHash: 1 }, SHADER)).toBe(false);
  });
});

test("cosmeticPlugFor: what fits goes as is, a transmog of the piece itself as the default", () => {
  expect(cosmeticPlugFor(manifest, helmet, ORN)).toBe(ORN);
  expect(cosmeticPlugFor(manifest, helmet, SHADER)).toBe(SHADER);
  expect(cosmeticPlugFor(manifest, helmet, helmet.itemHash)).toBe(DEFAULT_ORNAMENT_HASH);
  expect(cosmeticPlugFor(manifest, helmet, EXOTIC_ORN)).toBeUndefined();
  // Without an ornament socket there's nothing to swap to, and nothing fits.
  expect(cosmeticPlugFor(manifest, { itemHash: 7 }, 7)).toBeUndefined();
});
