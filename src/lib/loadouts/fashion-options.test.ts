import { describe, expect, test } from "vitest";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import type { ArmorPiece } from "@/lib/armory/normalize";
import { fashionUnlocksFromProfile } from "@/lib/armory/fashion-unlocks";
import { DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH } from "./fashion";
import { fashionOptionsForPiece, fashionOptionsForSlot, ornamentGroup } from "./fashion-options";

// Hunter helmet plug sets, shaped like the live manifest: legendary pieces share one
// ornament set, exotics another that also lists the exotic ornaments.
const LEGENDARY_SET = 667102694;
const EXOTIC_SET = 2617167786;
const SHADER_SET = 236342179;
const TITAN_SET = 3119404522;

const UNIVERSAL = 11; // "Zeta"
const UNIVERSAL_2 = 12; // "Alpha"
const UNIVERSAL_LOCKED = 13;
const SHARED_HEAD = 14;
const LEGACY_SET_ORN = 15;
const EXOTIC_ORN = 16;
const TITAN_ORN = 17;
const SHADER = 21;
const SHADER_REISSUE = 22;
const SHADER_LOCKED = 23;

type Def = { name: string; category: string; icon?: string; redacted?: boolean };
const defs: Record<number, Def> = {
  [DEFAULT_ORNAMENT_HASH]: { name: "Default Ornament", category: "armor_skins_empty" },
  [DEFAULT_SHADER_HASH]: { name: "Default Shader", category: "shader" },
  [UNIVERSAL]: { name: "Zeta", category: "armor_skins_hunter_head", icon: "/z.png" },
  [UNIVERSAL_2]: { name: "Alpha", category: "armor_skins_hunter_head" },
  [UNIVERSAL_LOCKED]: { name: "Locked", category: "armor_skins_hunter_head" },
  [SHARED_HEAD]: { name: "Shared", category: "armor_skins_shared_head" },
  [LEGACY_SET_ORN]: { name: "Legacy", category: "v300_armor_skins_hunter_vanguard_head0" },
  [EXOTIC_ORN]: { name: "Exotic Look", category: "armor_skins_hunter_exotic_head" },
  [TITAN_ORN]: { name: "Titan Look", category: "armor_skins_titan_head" },
  [SHADER]: { name: "Glow", category: "shader", icon: "/s.png" },
  [SHADER_REISSUE]: { name: "Glow", category: "shader", icon: "/s.png" },
  [SHADER_LOCKED]: { name: "Dark", category: "shader" },
};
const plugSets: Record<number, number[]> = {
  [LEGENDARY_SET]: [DEFAULT_ORNAMENT_HASH, UNIVERSAL, UNIVERSAL_2, UNIVERSAL_LOCKED, SHARED_HEAD, LEGACY_SET_ORN],
  [EXOTIC_SET]: [DEFAULT_ORNAMENT_HASH, EXOTIC_ORN, UNIVERSAL, UNIVERSAL_2],
  [SHADER_SET]: [DEFAULT_SHADER_HASH, SHADER, SHADER_REISSUE, SHADER_LOCKED],
  [TITAN_SET]: [DEFAULT_ORNAMENT_HASH, TITAN_ORN],
};
const manifest = {
  def: (table: string, hash: number | null | undefined) => {
    if (hash == null) return undefined;
    if (table === "DestinyPlugSetDefinition") {
      const items = plugSets[hash];
      return items && { reusablePlugItems: items.map((plugItemHash) => ({ plugItemHash })) };
    }
    const d = defs[hash];
    return (
      d && {
        redacted: d.redacted,
        displayProperties: { name: d.name, icon: d.icon },
        plug: { plugCategoryIdentifier: d.category },
      }
    );
  },
} as unknown as Manifest;

const piece = (
  instanceId: string,
  classType: number,
  ornamentSet: number,
  isExotic = false,
): ArmorPiece =>
  ({
    instanceId,
    itemHash: 1000 + Number(instanceId.replace(/\D/g, "") || 0),
    classType,
    slot: "helmet",
    isExotic,
    cosmeticSockets: {
      ornament: { index: 10, plugSetHash: ornamentSet, defaultPlugHash: DEFAULT_ORNAMENT_HASH },
      shader: { index: 4, plugSetHash: SHADER_SET, defaultPlugHash: DEFAULT_SHADER_HASH },
    },
  }) as unknown as ArmorPiece;

const legendary = piece("l1", 1, LEGENDARY_SET);
const exotic = piece("e1", 1, EXOTIC_SET, true);
const titan = piece("t1", 0, TITAN_SET);

const plug = (plugItemHash: number, canInsert: boolean, enabled: boolean) => ({
  plugItemHash,
  canInsert,
  enabled,
});

describe("fashionUnlocksFromProfile", () => {
  const profile = {
    profilePlugSets: {
      data: {
        plugs: {
          // An ornament socket set: unlocked means canInsert.
          [LEGENDARY_SET]: [
            plug(DEFAULT_ORNAMENT_HASH, true, true),
            plug(UNIVERSAL, true, true),
            plug(UNIVERSAL_2, true, false),
            plug(UNIVERSAL_LOCKED, false, true),
            plug(SHARED_HEAD, true, true),
          ],
          // Since universal exotic ornaments, the exotic set lists only the default.
          [EXOTIC_SET]: [plug(DEFAULT_ORNAMENT_HASH, true, true)],
          // Shaders: unlocked means enabled.
          [SHADER_SET]: [
            plug(DEFAULT_SHADER_HASH, true, true),
            plug(SHADER, false, true),
            plug(SHADER_REISSUE, true, true),
            plug(SHADER_LOCKED, true, false),
          ],
          // Not fashion at all.
          999: [plug(777, true, true)],
        },
      },
    },
    itemComponents: {
      reusablePlugs: {
        data: {
          // The exotic's own ornament socket is the one signal for exotic ornaments.
          e1: { plugs: { 10: [plug(DEFAULT_ORNAMENT_HASH, true, true), plug(EXOTIC_ORN, true, true)] } },
          // A legendary's live socket says nothing about exotic ornaments.
          l1: { plugs: { 10: [plug(TITAN_ORN, true, true)] } },
        },
      },
    },
  } as unknown as DestinyProfileResponse;

  test("ornament sets by canInsert, shaders by enabled, exotics from their own socket", () => {
    const unlocks = fashionUnlocksFromProfile(profile, manifest, [legendary, exotic]);
    expect([...(unlocks ?? [])].sort((a, b) => a - b)).toEqual(
      [UNIVERSAL, UNIVERSAL_2, SHARED_HEAD, EXOTIC_ORN, SHADER, SHADER_REISSUE].sort((a, b) => a - b),
    );
  });

  test("no plug-set data at all is unknown, not nothing", () => {
    expect(fashionUnlocksFromProfile({} as DestinyProfileResponse, manifest, [legendary])).toBeUndefined();
  });
});

describe("fashionOptionsForPiece", () => {
  const unlocks = new Set([UNIVERSAL, UNIVERSAL_2, SHARED_HEAD, LEGACY_SET_ORN, EXOTIC_ORN, SHADER, SHADER_REISSUE, TITAN_ORN]);
  const names = (list: { name: string }[]) => list.map((o) => o.name);

  test("a legendary helmet: unlocked universal and shared ornaments, no legacy or exotic ones", () => {
    const options = fashionOptionsForPiece(manifest, legendary, unlocks);
    expect(names(options.ornaments)).toEqual(["Alpha", "Shared", "Zeta"]);
    expect(options.exoticOrnaments).toEqual([]);
    expect(options.ornaments[2]).toEqual({
      hash: UNIVERSAL,
      kind: "ornament",
      name: "Zeta",
      icon: "/z.png",
      exotic: false,
    });
  });

  test("an exotic helmet also gets the exotic ornaments, under their own heading", () => {
    const options = fashionOptionsForPiece(manifest, exotic, unlocks);
    expect(names(options.ornaments)).toEqual(["Alpha", "Zeta"]);
    expect(names(options.exoticOrnaments)).toEqual(["Exotic Look"]);
    expect(options.exoticOrnaments[0].exotic).toBe(true);
  });

  test("shaders: unlocked only, one cell per reissued look, defaults never offered", () => {
    const options = fashionOptionsForPiece(manifest, legendary, unlocks);
    expect(options.shaders.map((o) => o.hash)).toEqual([SHADER]);
  });

  test("unknown unlocks offer nothing; a piece without sockets offers nothing", () => {
    expect(fashionOptionsForPiece(manifest, legendary, undefined)).toEqual({
      ornaments: [],
      exoticOrnaments: [],
      shaders: [],
    });
    expect(
      fashionOptionsForPiece(manifest, { ...legendary, cosmeticSockets: undefined }, unlocks),
    ).toEqual({ ornaments: [], exoticOrnaments: [], shaders: [] });
  });
});

describe("fashionOptionsForSlot", () => {
  const unlocks = new Set([UNIVERSAL, EXOTIC_ORN, TITAN_ORN, SHADER]);

  test("the union of the class's own pieces in that slot", () => {
    const options = fashionOptionsForSlot(manifest, [legendary, exotic, titan], 1, "helmet", unlocks);
    expect(options.ornaments.map((o) => o.hash)).toEqual([UNIVERSAL]);
    expect(options.exoticOrnaments.map((o) => o.hash)).toEqual([EXOTIC_ORN]);
    expect(options.shaders.map((o) => o.hash)).toEqual([SHADER]);
  });

  test("another class's pieces still supply shaders; any class offers shaders only", () => {
    const hunterFromTitan = fashionOptionsForSlot(manifest, [titan], 1, "helmet", unlocks);
    expect(hunterFromTitan.ornaments).toEqual([]);
    expect(hunterFromTitan.shaders.map((o) => o.hash)).toEqual([SHADER]);
    const any = fashionOptionsForSlot(manifest, [legendary, titan], 3, "helmet", unlocks);
    expect(any.ornaments).toEqual([]);
    expect(any.shaders.map((o) => o.hash)).toEqual([SHADER]);
  });

  test("another slot's pieces supply nothing", () => {
    expect(fashionOptionsForSlot(manifest, [legendary], 1, "chest", unlocks).shaders).toEqual([]);
  });
});

test("ornamentGroup matches class and slot exactly", () => {
  expect(ornamentGroup("armor_skins_warlock_arms", 2, "arms")).toBe("universal");
  expect(ornamentGroup("armor_skins_warlock_exotic_class", 2, "classItem")).toBe("exotic");
  expect(ornamentGroup("armor_skins_warlock_arms", 1, "arms")).toBeUndefined();
  expect(ornamentGroup("armor_skins_warlock_arms", 2, "legs")).toBeUndefined();
  expect(ornamentGroup("armor_skins_shared_head", 0, "helmet")).toBe("universal");
  expect(ornamentGroup("armor_skins_shared_head", 0, "chest")).toBeUndefined();
  expect(ornamentGroup("v300_armor_skins_titan_trials_head0", 0, "helmet")).toBeUndefined();
  expect(ornamentGroup("armor_skins_titan_head", 3, "helmet")).toBeUndefined();
});
