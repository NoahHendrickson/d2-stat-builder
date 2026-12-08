// Equipping a loadout that has lost an armor piece: the rest goes on, and nothing meant
// for the missing piece lands anywhere else.
import { describe, expect, test } from "vitest";
import type { ArmoryCharacter } from "../armory/fetch";
import type { ArmorPiece } from "../armory/normalize";
import { DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { SLOT_BUCKETS, type ArmorSlot } from "../armory/stats";
import type { Manifest } from "../manifest/load";
import { compileLoadout } from "./compile-loadout";
import { resolveLoadout } from "./resolve";
import type { SavedLoadout } from "./types";

const CHAR = "2305843009200000001";
const HELMET = 500;
const CHEST = 501;
const EMPTY = 800;
const HEALTH = 810;
const SHADER = 900;

const general = (name: string, energyCost = 0) => ({
  displayProperties: { name },
  plug: { plugCategoryIdentifier: "enhancements.v2_general", energyCost: { energyCost } },
});
const items: Record<number, unknown> = {
  [HELMET]: { displayProperties: { name: "Lost Helm" }, inventory: { bucketTypeHash: SLOT_BUCKETS.helmet } },
  [CHEST]: { displayProperties: { name: "Chest" }, inventory: { bucketTypeHash: SLOT_BUCKETS.chest } },
  [EMPTY]: general("Empty Mod Socket"),
  [HEALTH]: general("Health Mod", 3),
  [SHADER]: { displayProperties: { name: "Shader" }, plug: { plugCategoryIdentifier: "shader" } },
};
const plugSets: Record<number, number[]> = { 1: [EMPTY, HEALTH], 2: [DEFAULT_SHADER_HASH, SHADER] };
const manifest = {
  def: (table: string, hash: number) =>
    table === "DestinyPlugSetDefinition"
      ? plugSets[hash] && { reusablePlugItems: plugSets[hash].map((plugItemHash) => ({ plugItemHash })) }
      : table === "DestinyInventoryItemDefinition"
        ? items[hash]
        : undefined,
} as unknown as Manifest;

const piece = (instanceId: string, slot: ArmorSlot, over: Partial<ArmorPiece> = {}) =>
  ({
    instanceId,
    itemHash: slot === "helmet" ? HELMET : CHEST,
    name: instanceId,
    slot,
    classType: 1,
    isExotic: false,
    location: "inventory",
    characterId: CHAR,
    stats: [0, 0, 0, 0, 0, 0],
    baseStats: [0, 0, 0, 0, 0, 0],
    energy: { capacity: 10, used: 0 },
    armorSockets: [
      { index: 0, kind: "general", category: "enhancements.v2_general", plugHash: EMPTY, plugSetHash: 1, emptyPlugHash: EMPTY },
    ],
    cosmeticSockets: {
      shader: { index: 4, plugHash: DEFAULT_SHADER_HASH, plugSetHash: 2, emptyPlugHash: DEFAULT_SHADER_HASH },
    },
    ...over,
  }) as unknown as ArmorPiece;

const character = { id: CHAR, classType: 1, subclassItems: [] } as unknown as ArmoryCharacter;

const saved = (modPlacement?: SavedLoadout["modPlacement"]) =>
  ({
    loadout: {
      name: "Build",
      classType: 1,
      equipped: [
        { id: "gone", hash: HELMET },
        { id: "chest", hash: CHEST },
      ],
      unequipped: [],
      parameters: { mods: [HEALTH], modsByBucket: { [SLOT_BUCKETS.helmet]: [SHADER] } },
    },
    ...(modPlacement ? { modPlacement } : {}),
  }) as unknown as SavedLoadout;

const compile = (loadout: SavedLoadout, owned: ArmorPiece[]) =>
  compileLoadout({
    saved: loadout,
    resolved: resolveLoadout(loadout.loadout, new Map(owned.map((p) => [p.instanceId, p])), manifest),
    character,
    owned,
    fashionUnlocks: new Set([SHADER]),
    manifest,
  });

describe("a loadout with a missing armor piece", () => {
  const worn = piece("worn-helm", "helmet", { location: "equipped" });

  test("equips the rest, says what's gone, and leaves the worn piece alone", () => {
    const out = compile(saved({ gone: { 0: HEALTH } }), [worn, piece("chest", "chest")]);
    expect(out.items.map((i) => i.itemInstanceId)).toEqual(["chest"]);
    expect(out.plan.skipped).toEqual(["Lost Helm is no longer in your inventory"]);
    // Its fashion isn't put on the helmet worn now.
    expect(out.targets.items.map((t) => t.itemInstanceId)).toEqual(["chest"]);
  });

  test("its placed mod doesn't move to another piece", () => {
    const owned = [worn, piece("chest", "chest")];
    expect(compile(saved({ gone: { 0: HEALTH } }), owned).plan.assigned).toEqual({});
    // With no saved placement there's no telling whose mod it was, so it still goes on.
    expect(compile(saved(), owned).plan.assigned).toEqual({ chest: { 0: HEALTH } });
  });

  test("a worn exotic in its slot makes way for the loadout's own, with the same class's armor", () => {
    const out = compile(saved(), [
      piece("worn-exotic", "helmet", { location: "equipped", isExotic: true }),
      piece("titan-helm", "helmet", { classType: 0, location: "vault", power: 900 }),
      piece("legendary-helm", "helmet", { location: "vault", power: 100 }),
      piece("chest", "chest", { isExotic: true }),
    ]);
    expect(out.equipArmor.map((p) => p.instanceId)).toEqual(["legendary-helm", "chest"]);
    expect(out.items.map((i) => i.itemInstanceId)).toEqual(["legendary-helm", "chest"]);
  });
});

test("fashion for a slot the loadout has no armor in goes on the swapped-in legendary, not the exotic it replaces", () => {
  const loadout = saved();
  loadout.loadout.equipped = [{ id: "chest", hash: CHEST }];
  const out = compile(loadout, [
    piece("worn-exotic", "helmet", { location: "equipped", isExotic: true }),
    piece("legendary-helm", "helmet"),
    piece("chest", "chest", { isExotic: true }),
  ]);
  expect(out.targets.items.filter((t) => t.kind === "cosmetic").map((t) => t.itemInstanceId)).toEqual(["legendary-helm"]);
});
