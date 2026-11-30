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

const helmet = (shader = SHADER, ornament = DEFAULT_ORNAMENT_HASH, location = "inventory"): FashionApplyPiece => ({
  instanceId: "h1",
  itemHash: 500,
  name: "Helm",
  slot: "helmet",
  location,
  characterId: "c1",
  cosmeticSockets: {
    shader: { index: 4, plugHash: shader, plugSetHash: SHADER_SET, emptyPlugHash: DEFAULT_SHADER_HASH },
    ornament: { index: 10, plugHash: ornament, plugSetHash: LEGENDARY_SET, emptyPlugHash: DEFAULT_ORNAMENT_HASH },
  },
});
const unlocks = new Set([ORN, SHADER, OTHER_CLASS_ORN]);
const H = ARMOR_BUCKET_BY_SLOT.helmet;
const C = ARMOR_BUCKET_BY_SLOT.chest;
const plan = (
  modsByBucket: Record<number, number[]> | undefined,
  opts: { loadoutPieces?: FashionApplyPiece[]; owned?: FashionApplyPiece[]; unlocks?: ReadonlySet<number> } = {},
) =>
  planFashionApply({
    modsByBucket,
    loadoutPieces: opts.loadoutPieces ?? [helmet()],
    owned: opts.owned ?? [],
    characterId: "c1",
    manifest,
    unlocks: "unlocks" in opts ? opts.unlocks : unlocks,
  });

describe("planFashionApply", () => {
  test("each pick becomes a socket target on the slot's piece, ornament then shader", () => {
    const p = plan({ [H]: [SHADER, ORN] });
    expect(p.skipped).toEqual([]);
    expect(p.targets).toEqual([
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

  test("a slot the loadout leaves empty uses what the character wears there", () => {
    const worn = { ...helmet(SHADER, DEFAULT_ORNAMENT_HASH, "equipped"), instanceId: "worn" };
    const elsewhere = { ...worn, instanceId: "other", characterId: "c2" };
    const p = plan({ [H]: [ORN] }, { loadoutPieces: [], owned: [elsewhere, worn] });
    expect(p.targets.map((t) => t.itemInstanceId)).toEqual(["worn"]);
  });

  test("no stored fashion sends nothing", () => {
    expect(plan(undefined)).toEqual({ targets: [], skipped: [] });
  });

  test("defaults always go in; a transmog of the piece itself goes in as the default", () => {
    const p = plan({ [H]: [500, DEFAULT_SHADER_HASH] }, { loadoutPieces: [helmet(SHADER, ORN)], unlocks: new Set([SHADER]) });
    expect(p.skipped).toEqual([]);
    expect(p.targets[0].sockets.map((s) => s.plug)).toEqual([DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH]);
  });

  test("skips with a reason: nothing in the slot, doesn't fit, not unlocked", () => {
    const p = plan({ [H]: [OTHER_CLASS_ORN, LOCKED_SHADER], [C]: [SHADER] });
    expect(p.targets).toEqual([]);
    expect(p.skipped).toEqual([
      "Titan Ornament doesn't fit Helm",
      "Locked Shader isn't unlocked on your account",
      "Shader: nothing is equipped as your chest armor",
    ]);
  });

  test("a worn shader that isn't unlocked goes along as the socket's protect", () => {
    const p = plan({ [H]: [SHADER, ORN] }, { loadoutPieces: [helmet(UNIQUE_SHADER)] });
    expect(p.skipped).toEqual([]);
    expect(p.targets[0].sockets).toEqual([
      { index: 10, plug: ORN, current: DEFAULT_ORNAMENT_HASH },
      { index: 4, plug: SHADER, current: UNIQUE_SHADER, protect: UNIQUE_SHADER },
    ]);
  });

  test("unknown unlocks protect any worn shader that isn't a default, and skip nothing", () => {
    const p = plan({ [H]: [LOCKED_SHADER] }, { loadoutPieces: [helmet(UNIQUE_SHADER)], unlocks: undefined });
    expect(p.skipped).toEqual([]);
    expect(p.targets[0].sockets).toEqual([
      { index: 4, plug: LOCKED_SHADER, current: UNIQUE_SHADER, protect: UNIQUE_SHADER },
    ]);
    const plain = plan({ [H]: [LOCKED_SHADER] }, { loadoutPieces: [helmet(DEFAULT_SHADER_HASH)], unlocks: undefined });
    expect(plain.targets[0].sockets[0]).not.toHaveProperty("protect");
  });

  test("a piece without that socket skips the pick", () => {
    const bare = { ...helmet(), cosmeticSockets: { shader: helmet().cosmeticSockets!.shader } };
    expect(plan({ [H]: [ORN] }, { loadoutPieces: [bare] }).skipped).toEqual(["Ornament: Helm has no ornament socket"]);
  });
});
