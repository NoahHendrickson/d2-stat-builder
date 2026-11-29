import { describe, expect, test } from "vitest";
import type { Manifest } from "../manifest/load";
import { DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { SLOT_BUCKETS as ARMOR_BUCKET_BY_SLOT } from "../armory/stats";
import { planFashionApply, type FashionApplyPiece } from "./fashion-apply";

const ORN = 11;
const OTHER_CLASS_ORN = 12;
const SHADER = 21;
const LOCKED_SHADER = 22;
const UNIQUE_SHADER = 23;
const LEGENDARY_SET = 1;
const SHADER_SET = 2;

const defs: Record<number, { name: string; category: string }> = {
  [ORN]: { name: "Ornament", category: "armor_skins_hunter_head" },
  // The helmet itself: a transmog ornament of its own look.
  500: { name: "Helm", category: "armor_skins_hunter_head" },
  [OTHER_CLASS_ORN]: { name: "Titan Ornament", category: "armor_skins_titan_head" },
  [SHADER]: { name: "Shader", category: "shader" },
  [LOCKED_SHADER]: { name: "Locked Shader", category: "shader" },
  [UNIQUE_SHADER]: { name: "Unique Shader", category: "shader" },
  [DEFAULT_ORNAMENT_HASH]: { name: "Default Ornament", category: "armor_skins_empty" },
  [DEFAULT_SHADER_HASH]: { name: "Default Shader", category: "shader" },
};
const plugSets: Record<number, number[]> = {
  [LEGENDARY_SET]: [DEFAULT_ORNAMENT_HASH, ORN, 500],
  [SHADER_SET]: [DEFAULT_SHADER_HASH, SHADER, LOCKED_SHADER, UNIQUE_SHADER],
};
const manifest = {
  def: (table: string, hash: number | null | undefined) => {
    if (hash == null) return undefined;
    if (table === "DestinyPlugSetDefinition") {
      return plugSets[hash] && { reusablePlugItems: plugSets[hash].map((plugItemHash) => ({ plugItemHash })) };
    }
    const d = defs[hash];
    return d && { displayProperties: { name: d.name }, plug: { plugCategoryIdentifier: d.category } };
  },
} as unknown as Manifest;

const helmet = (shader = SHADER, ornament = DEFAULT_ORNAMENT_HASH): FashionApplyPiece => ({
  instanceId: "h1",
  itemHash: 500,
  name: "Helm",
  slot: "helmet",
  cosmeticSockets: {
    shader: { index: 4, plugHash: shader, plugSetHash: SHADER_SET, emptyPlugHash: DEFAULT_SHADER_HASH },
    ornament: { index: 10, plugHash: ornament, plugSetHash: LEGENDARY_SET, emptyPlugHash: DEFAULT_ORNAMENT_HASH },
  },
});
const unlocks = new Set([ORN, SHADER, OTHER_CLASS_ORN]);
const H = ARMOR_BUCKET_BY_SLOT.helmet;
const C = ARMOR_BUCKET_BY_SLOT.chest;

describe("planFashionApply", () => {
  test("each pick becomes a socket target on the slot's piece, ornament then shader", () => {
    const plan = planFashionApply({
      modsByBucket: { [H]: [SHADER, ORN] },
      pieces: { helmet: helmet() },
      manifest,
      unlocks,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.targets).toEqual([
      {
        kind: "cosmetic",
        itemInstanceId: "h1",
        sockets: [
          { index: 10, plug: ORN, current: DEFAULT_ORNAMENT_HASH },
          { index: 4, plug: SHADER, current: SHADER },
        ],
      },
    ]);
  });

  test("no stored fashion sends nothing", () => {
    expect(planFashionApply({ modsByBucket: undefined, pieces: { helmet: helmet() }, manifest, unlocks })).toEqual({
      targets: [],
      skipped: [],
    });
  });

  test("defaults always go in; a transmog of the piece itself goes in as the default", () => {
    const plan = planFashionApply({
      modsByBucket: { [H]: [500, DEFAULT_SHADER_HASH] },
      pieces: { helmet: helmet(SHADER, ORN) },
      manifest,
      unlocks: new Set([SHADER]),
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.targets[0].sockets.map((s) => s.plug)).toEqual([DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH]);
  });

  test("skips with a reason: nothing in the slot, doesn't fit, not unlocked", () => {
    const plan = planFashionApply({
      modsByBucket: { [H]: [OTHER_CLASS_ORN, LOCKED_SHADER], [C]: [SHADER] },
      pieces: { helmet: helmet() },
      manifest,
      unlocks,
    });
    expect(plan.targets).toEqual([]);
    expect(plan.skipped).toEqual([
      "Titan Ornament doesn't fit Helm",
      "Locked Shader isn't unlocked on your account",
      "Shader: nothing is equipped as your chest armor",
    ]);
  });

  test("a worn shader the player hasn't unlocked is kept: it couldn't be put back", () => {
    const plan = planFashionApply({
      modsByBucket: { [H]: [SHADER, ORN] },
      pieces: { helmet: helmet(UNIQUE_SHADER) },
      manifest,
      unlocks,
    });
    expect(plan.skipped).toEqual([
      "Kept Unique Shader on Helm: it isn't unlocked, so it couldn't be put back",
    ]);
    expect(plan.targets[0].sockets).toEqual([{ index: 10, plug: ORN, current: DEFAULT_ORNAMENT_HASH }]);
  });

  test("unknown unlocks don't skip anything (Bungie's answer will say)", () => {
    const plan = planFashionApply({
      modsByBucket: { [H]: [LOCKED_SHADER] },
      pieces: { helmet: helmet(UNIQUE_SHADER) },
      manifest,
      unlocks: undefined,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.targets[0].sockets).toEqual([{ index: 4, plug: LOCKED_SHADER, current: UNIQUE_SHADER }]);
  });

  test("a piece without that socket skips the pick", () => {
    const bare = { ...helmet(), cosmeticSockets: { shader: helmet().cosmeticSockets!.shader } };
    const plan = planFashionApply({ modsByBucket: { [H]: [ORN] }, pieces: { helmet: bare }, manifest, unlocks });
    expect(plan.skipped).toEqual(["Ornament: Helm has no ornament socket"]);
  });
});
