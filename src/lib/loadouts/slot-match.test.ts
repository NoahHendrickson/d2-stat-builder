import { describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { disabledModWarnings } from "./compile-loadout";
import { verifySet, wearing } from "./set-verification";
import { planSetStaging } from "./set-staging";
import type { Armory, ArmoryCharacter } from "../armory/fetch";
import type { ArmorPiece } from "../armory/normalize";
import { DEFAULT_ORNAMENT_HASH, DEFAULT_SHADER_HASH } from "../armory/cosmetics";
import { ARTIFACT_BUCKET } from "../armory/artifact-items";
import { ARMOR_SLOTS, SLOT_BUCKETS, type ArmorSlot } from "../armory/stats";
import { SUPER_SOCKET_CATEGORY_HASH } from "../dim/subclasses";
import type { InGameLoadoutSlot, SlotIdentifiers } from "../bungie/ingame-loadouts";
import type { Manifest } from "../manifest/load";
import { resolveLoadout } from "./resolve";
import { commitEditedLoadout } from "./commit";
import { withSlotFashion } from "./fashion";
import { inGameSlotToLoadout } from "./ingame-import";
import { withSlotMoved, type ActivitySet } from "./activity-sets";
import { classifySlotMatch, planSetSlots } from "./slot-match";
import type { SavedLoadout } from "./types";

const CHAR = "2305843009200000001";
const STRIKER = 2932390016;
const E_GEN = 800;
const E_SLOT = 801;
const MOD_STAT_3 = 810; // cost 3
const MOD_STAT_1 = 811; // cost 1
const MOD_FINDER = 821;
const MOD_FONT_3 = 820; // cost 3
const SHADER_A = 900;
const SHADER_UNOWNED = 901;
const ORNAMENT_A = 910;
const ART_HASH = 1000;
const ART_EMPTY = 1010;
const ART_PERK_1 = 1001;
const ART_PERK_2 = 1002;

const items: Record<number, unknown> = {
  [STRIKER]: {
    displayProperties: { name: "Striker" },
    sockets: {
      socketEntries: [
        { singleInitialItemHash: 301, reusablePlugSetHash: 12, socketTypeHash: 50 },
        { singleInitialItemHash: 401, reusablePlugSetHash: 13, socketTypeHash: 51 },
        { singleInitialItemHash: 411, reusablePlugSetHash: 14, socketTypeHash: 52 },
        { singleInitialItemHash: 421, reusablePlugSetHash: 15, socketTypeHash: 53 },
        { singleInitialItemHash: 431, reusablePlugSetHash: 16, socketTypeHash: 54 },
        { singleInitialItemHash: 90, reusablePlugSetHash: 10 },
        { singleInitialItemHash: 90, reusablePlugSetHash: 10 },
        ...Array(6).fill({ singleInitialItemHash: 91, reusablePlugSetHash: 11 }),
      ],
    },
  },
  90: { displayProperties: { name: "Empty Aspect" } },
  91: { displayProperties: { name: "Empty Fragment" } },
  101: { displayProperties: { name: "Aspect 1" }, investmentStats: [{ statTypeHash: 2223994109, value: 2 }] },
  201: { displayProperties: { name: "Fragment 1" } },
  202: { displayProperties: { name: "Fragment 2" } },
  301: { displayProperties: { name: "Fist of Havoc" } },
  302: { displayProperties: { name: "Thundercrash" } },
  [E_GEN]: { displayProperties: { name: "Empty General" }, plug: { plugCategoryIdentifier: "enhancements.v2_general" } },
  [E_SLOT]: { displayProperties: { name: "Empty Slot" }, plug: { plugCategoryIdentifier: "enhancements.v2_head" } },
  [MOD_STAT_3]: {
    perks: [{ perkHash: 1 }],
    displayProperties: { name: "Major Mod" },
    plug: { plugCategoryIdentifier: "enhancements.v2_general", energyCost: { energyCost: 3 } },
  },
  [MOD_STAT_1]: {
    displayProperties: { name: "Minor Mod" },
    plug: { plugCategoryIdentifier: "enhancements.v2_general", energyCost: { energyCost: 1 } },
  },
  [MOD_FINDER]: {
    displayProperties: { name: "Finder" },
    plug: { plugCategoryIdentifier: "enhancements.v2_head", energyCost: { energyCost: 3 } },
  },
  [MOD_FONT_3]: {
    perks: [{ perkHash: 1 }],
    displayProperties: { name: "Font Mod" },
    plug: { plugCategoryIdentifier: "enhancements.v2_head", energyCost: { energyCost: 3 } },
  },
  [SHADER_A]: { displayProperties: { name: "Shader A" }, plug: { plugCategoryIdentifier: "shader" } },
  [SHADER_UNOWNED]: { displayProperties: { name: "Unowned Shader" }, plug: { plugCategoryIdentifier: "shader" } },
  [ORNAMENT_A]: { displayProperties: { name: "Ornament A" }, plug: { plugCategoryIdentifier: "armor_skins_shared_head" } },
  [DEFAULT_ORNAMENT_HASH]: { plug: { plugCategoryIdentifier: "armor_skins_empty" } },
  700: { displayProperties: { name: "Kinetic Rifle" }, inventory: { bucketTypeHash: 1498876634 } },
  [ART_HASH]: {
    displayProperties: { name: "Artifact" },
    inventory: { bucketTypeHash: ARTIFACT_BUCKET },
    sockets: {
      socketEntries: [
        { singleInitialItemHash: ART_EMPTY, reusablePlugSetHash: 20, socketTypeHash: 60 },
        { singleInitialItemHash: ART_EMPTY, reusablePlugSetHash: 20, socketTypeHash: 60 },
      ],
    },
  },
};
ARMOR_SLOTS.forEach((slot, i) => {
  items[500 + i] = { displayProperties: { name: slot }, inventory: { bucketTypeHash: SLOT_BUCKETS[slot] } };
});

const manifest = {
  def: (table: string, hash: number) => {
    if (table === "DestinyInventoryItemDefinition") return items[hash];
    if (table === "DestinyPlugSetDefinition") {
      const sets: Record<number, number[]> = {
        1: [E_GEN, MOD_STAT_3, MOD_STAT_1],
        2: [E_SLOT, MOD_FONT_3, MOD_FINDER],
        3: [DEFAULT_SHADER_HASH, SHADER_A],
        4: [DEFAULT_ORNAMENT_HASH, ORNAMENT_A],
        10: [90, 101],
        11: [91, 201, 202],
        12: [301, 302],
        20: [ART_EMPTY, ART_PERK_1, ART_PERK_2],
      };
      return sets[hash] && { reusablePlugItems: sets[hash].map((plugItemHash) => ({ plugItemHash })) };
    }
    if (table === "DestinySocketTypeDefinition") {
      const types: Record<number, unknown> = {
        50: { socketCategoryHash: SUPER_SOCKET_CATEGORY_HASH },
        51: { plugWhitelist: [{ categoryIdentifier: "titan.arc.class_abilities" }] },
        52: { plugWhitelist: [{ categoryIdentifier: "titan.arc.movement" }] },
        53: { plugWhitelist: [{ categoryIdentifier: "titan.arc.melee" }] },
        54: { plugWhitelist: [{ categoryIdentifier: "shared.arc.grenades" }] },
        60: { plugWhitelist: [{ categoryIdentifier: "artifact_perks" }] },
      };
      return types[hash];
    }
    return undefined;
  },
} as unknown as Manifest;

const makePiece = (slot: ArmorSlot, i: number, shaderPlug = DEFAULT_SHADER_HASH): ArmorPiece =>
  ({
    instanceId: `armor-${slot}`,
    itemHash: 500 + i,
    name: slot,
    stats: [0, 0, 0, 0, 0, 0],
    baseStats: [0, 0, 0, 0, 0, 0],
    slot,
    classType: 0,
    isExotic: false,
    location: "equipped",
    characterId: CHAR,
    energy: { capacity: 10, used: 0 },
    armorSockets: [
      { index: 0, kind: "general", category: "enhancements.v2_general", plugHash: E_GEN, emptyPlugHash: E_GEN, plugSetHash: 1 },
      { index: 1, kind: "other", category: "enhancements.v2_head", plugHash: E_SLOT, emptyPlugHash: E_SLOT, plugSetHash: 2 },
      { index: 2, kind: "other", category: "enhancements.v2_head", plugHash: E_SLOT, emptyPlugHash: E_SLOT, plugSetHash: 2 },
    ],
    cosmeticSockets: {
      shader: { index: 4, plugHash: shaderPlug, plugSetHash: 3, emptyPlugHash: DEFAULT_SHADER_HASH },
      ornament: { index: 5, plugHash: DEFAULT_ORNAMENT_HASH, plugSetHash: 4, emptyPlugHash: DEFAULT_ORNAMENT_HASH },
    },
  }) as unknown as ArmorPiece;

const pieces = ARMOR_SLOTS.map((slot, i) => makePiece(slot, i));
const pieceMap = new Map(pieces.map((p) => [p.instanceId, p]));
const weapon = {
  instanceId: "gun-1",
  itemHash: 700,
  name: "Kinetic Rifle",
  typeName: "Auto Rifle",
  slot: "kinetic" as const,
  location: "equipped" as const,
  characterId: CHAR,
  isExotic: false,
};
const weaponMap = new Map([[weapon.instanceId, weapon]]);
const character: ArmoryCharacter = {
  id: CHAR,
  classType: 0,
  light: 2000,
  emblemBackgroundPath: "",
  dateLastPlayed: "",
  subclassItems: [
    {
      instanceId: "sub-arc",
      itemHash: STRIKER,
      subclass: "Arc",
      equipped: true,
      abilitySockets: { 0: 301 },
      aspectSockets: { 5: 101 },
      fragmentSockets: { 7: 201 },
    },
  ],
  artifacts: [{ instanceId: "art-1", itemHash: ART_HASH, equipped: true, perks: { 0: ART_PERK_1 } }],
};

const labels: SlotIdentifiers = { nameHash: 1, iconHash: 2, colorHash: 3 };

function matchingSlot(overrides?: Partial<InGameLoadoutSlot>): InGameLoadoutSlot {
  return {
    index: 0,
    ...labels,
    empty: false,
    items: [
      ...pieces.map((p) => ({
        itemInstanceId: p.instanceId,
        itemHash: p.itemHash,
        plugs:
          p.slot === "helmet"
            ? { 0: MOD_STAT_3, 1: MOD_FONT_3, 2: E_SLOT, 4: SHADER_A, 5: DEFAULT_ORNAMENT_HASH }
            : { 0: E_GEN, 1: E_SLOT, 2: E_SLOT, 4: DEFAULT_SHADER_HASH, 5: DEFAULT_ORNAMENT_HASH },
      })),
      { itemInstanceId: "gun-1", itemHash: 700, plugs: {} },
      { itemInstanceId: "sub-arc", itemHash: STRIKER, plugs: { 0: 302, 5: 101, 7: 201 } },
      { itemInstanceId: "art-1", itemHash: ART_HASH, plugs: { 0: ART_PERK_1, 1: ART_EMPTY } },
    ],
    ...overrides,
  };
}

function makeLoadout(opts?: {
  withWeapon?: boolean;
  withSubclass?: boolean;
  withArtifact?: boolean;
  withFashion?: boolean;
  pinned?: boolean;
  mods?: number[];
}): SavedLoadout {
  const {
    withWeapon = false,
    withSubclass = true,
    withArtifact = true,
    withFashion = true,
    pinned = true,
    mods = [MOD_STAT_3, MOD_FONT_3],
  } = opts ?? {};
  return {
    id: "l1",
    createdAt: 0,
    updatedAt: 0,
    version: 1,
    loadout: {
      id: "l1",
      name: "Arc Build",
      classType: 0,
      equipped: [
        ...pieces.map((p) => ({ id: p.instanceId, hash: p.itemHash })),
        ...(withWeapon ? [{ id: "gun-1", hash: 700 }] : []),
        ...(withSubclass ? [{ hash: STRIKER, socketOverrides: { 0: 302, 5: 101, 7: 201 } }] : []),
        ...(withArtifact ? [{ id: "art-1", hash: ART_HASH, socketOverrides: { 0: ART_PERK_1 } }] : []),
      ],
      unequipped: [],
      parameters: {
        mods,
        assumeArmorMasterwork: 4,
        ...(withFashion ? { modsByBucket: { [SLOT_BUCKETS.helmet]: [SHADER_A] } } : {}),
      },
    },
    ...(pinned ? { modPlacement: { "armor-helmet": { 0: MOD_STAT_3, 1: MOD_FONT_3 } } } : {}),
  };
}

function classify(
  slot: InGameLoadoutSlot,
  saved: SavedLoadout,
  customLabels: SlotIdentifiers = labels,
  customArmory: ArmorPiece[] = pieces,
) {
  const customPieceMap = new Map(customArmory.map((p) => [p.instanceId, p]));
  const resolved = resolveLoadout(saved.loadout, customPieceMap, manifest, weaponMap);
  const armory: Armory = {
    characters: [character],
    pieces: customArmory,
    weapons: [weapon],
    fashionUnlocks: new Set([SHADER_A, ORNAMENT_A]),
  } as unknown as Armory;
  return classifySlotMatch({
    slot,
    identifiers: customLabels,
    saved,
    resolved,
    character,
    armory,
    manifest,
  }).kind;
}

describe("classifySlotMatch", () => {
  test("two slots sharing a helmet can require different ornaments and keep the imported shader", () => {
    const original = matchingSlot();
    const data = inGameSlotToLoadout({ slot: original, name: "Raid", classType: 0, pieceMap, weaponMap, manifest });
    const edit = (ornament?: number) => ({
      ...makeLoadout(),
      ...commitEditedLoadout(data, {
        name: "Raid", notes: "",
        modsByBucket: withSlotFashion(data.loadout.parameters.modsByBucket, "helmet", { ornament, shader: SHADER_A }),
      }, manifest),
    });
    const dressed = edit(ORNAMENT_A);
    const other = matchingSlot({ index: 1 });
    other.items[0].plugs![5] = ORNAMENT_A;
    expect(classify(original, dressed)).toBe("apply");
    expect(classify(other, dressed)).toBe("exact");
    expect(classify(other, dressed, { ...labels, nameHash: 9 })).toBe("relabel-only");
    expect(classify(other, edit(DEFAULT_ORNAMENT_HASH))).toBe("apply");
    expect(classify(other, edit())).toBe("exact");
    delete other.items[0].plugs![5];
    expect(classify(other, dressed)).toBe("apply");
    expect(classify(other, edit())).toBe("exact");
    expect(data.loadout.parameters.modsByBucket?.[SLOT_BUCKETS.helmet]).toEqual([DEFAULT_ORNAMENT_HASH, SHADER_A]);
  });

  test("returns exact when gear, mods, subclass, artifact, fashion and labels all match", () => {
    expect(classify(matchingSlot(), makeLoadout({ withWeapon: true }))).toBe("exact");
  });

  test("returns relabel-only when gear and plugs match but labels differ", () => {
    expect(classify(matchingSlot(), makeLoadout(), { nameHash: 9, iconHash: 2, colorHash: 3 })).toBe("relabel-only");
  });

  test("armor-only loadout skips even when the slot holds weapons not specified by the loadout", () => {
    expect(classify(matchingSlot(), makeLoadout({ withWeapon: false }))).toBe("exact");
  });

  test("an empty slot needs apply, a dismantled unspecified weapon does not", () => {
    expect(classify(matchingSlot({ empty: true, items: [] }), makeLoadout())).toBe("apply");
    const dismantled = matchingSlot();
    dismantled.items[5] = { itemInstanceId: "gone-gun", plugs: {} };
    expect(classify(dismantled, makeLoadout())).toBe("exact");
    expect(classify(dismantled, makeLoadout({ withWeapon: true }))).toBe("apply");
  });

  test("returns apply when a stray energy-costing leftover mod sits in an unfilled armor socket", () => {
    const slot = matchingSlot();
    // Put an extra cost-3 Font mod in helmet socket 2 (unfilled by loadout).
    slot.items[0].plugs = { ...slot.items[0].plugs, 2: MOD_FONT_3 };
    expect(classify(slot, makeLoadout())).toBe("apply");
  });

  test("auto-placed mods match even when seated in a different valid socket on the slot", () => {
    const slot = matchingSlot();
    // Move Font mod from socket 1 to socket 2 on helmet.
    slot.items[0].plugs = { 0: MOD_STAT_3, 1: E_SLOT, 2: MOD_FONT_3, 4: SHADER_A, 5: DEFAULT_ORNAMENT_HASH };
    expect(classify(slot, makeLoadout({ pinned: false }))).toBe("exact");
    // Pinned placement requires socket 1 specifically.
    expect(classify(slot, makeLoadout({ pinned: true }))).toBe("apply");
  });

  test("returns apply when an armor mod socket is unset (missing from slot plugs)", () => {
    const slot = matchingSlot();
    slot.items[0].plugs = { 0: MOD_STAT_3, 1: MOD_FONT_3, 4: SHADER_A }; // socket 2 unset
    expect(classify(slot, makeLoadout())).toBe("apply");
  });

  test("returns apply when subclass, artifact, weapon or fashion differs", () => {
    const wrongSub = matchingSlot();
    wrongSub.items.find((i) => i.itemInstanceId === "sub-arc")!.plugs = { 0: 301, 5: 101, 7: 201 };
    expect(classify(wrongSub, makeLoadout())).toBe("apply");

    const wrongArt = matchingSlot();
    wrongArt.items.find((i) => i.itemInstanceId === "art-1")!.plugs = { 0: ART_PERK_2, 1: ART_EMPTY };
    expect(classify(wrongArt, makeLoadout())).toBe("apply");

    const wrongWeapon = matchingSlot();
    wrongWeapon.items = wrongWeapon.items.filter((i) => i.itemInstanceId !== "gun-1");
    expect(classify(wrongWeapon, makeLoadout({ withWeapon: true }))).toBe("apply");

    const wrongShader = matchingSlot();
    wrongShader.items[0].plugs = { ...wrongShader.items[0].plugs, 4: DEFAULT_SHADER_HASH };
    expect(classify(wrongShader, makeLoadout({ withFashion: true }))).toBe("apply");
  });

  test("returns apply when the live armor holds an unrecoverable shader (protected check)", () => {
    const withUnowned = pieces.map((p, i) => (i === 0 ? makePiece("helmet", 0, SHADER_UNOWNED) : p));
    expect(classify(matchingSlot(), makeLoadout({ withFashion: true }), labels, withUnowned)).toBe("apply");
  });

  test("a required piece in the vault needs a move, not a new snapshot", () => {
    const vaulted = pieces.map((p, i) =>
      i === 0 ? ({ ...p, location: "vault", characterId: undefined } as ArmorPiece) : p,
    );
    expect(classify(matchingSlot(), makeLoadout(), labels, vaulted)).toBe("exact");
  });
});

describe("classifySlotMatch says what differs", () => {
  const explain = (slot: InGameLoadoutSlot, saved: SavedLoadout) =>
    classifySlotMatch({
      slot,
      identifiers: labels,
      saved,
      resolved: resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap),
      character,
      armory: {
        characters: [character],
        pieces,
        weapons: [weapon],
        fashionUnlocks: new Set([SHADER_A, ORNAMENT_A]),
      } as unknown as Armory,
      manifest,
    });

  test("nothing for a match or a relabel", () => {
    expect(explain(matchingSlot(), makeLoadout())).toEqual({ kind: "exact", differences: [] });
    expect(explain(matchingSlot({ nameHash: 9 }), makeLoadout())).toEqual({ kind: "relabel-only", differences: [] });
  });

  test("a minor stat mod in the slot where the loadout has the major one (5 points apart)", () => {
    const slot = matchingSlot();
    slot.items[0].plugs = { ...slot.items[0].plugs, 0: MOD_STAT_1 };
    expect(explain(slot, makeLoadout())).toEqual({
      kind: "apply",
      differences: [{ kind: "plug", item: "helmet", current: MOD_STAT_1, wanted: MOD_STAT_3 }],
    });
    // Unpinned, the major mod may land on another piece, but it's still a change.
    expect(explain(slot, makeLoadout({ pinned: false })).kind).toBe("apply");
  });

  test("a pinned swap shows the two final differences without the temporary clear", () => {
    const slot = matchingSlot();
    Object.assign(slot.items[0].plugs!, { 1: MOD_FINDER, 2: MOD_FONT_3 });
    const saved = makeLoadout({ mods: [MOD_STAT_3, MOD_FONT_3, MOD_FINDER] });
    saved.modPlacement!["armor-helmet"][2] = MOD_FINDER;
    const { differences } = explain(slot, saved);
    expect(differences).toHaveLength(2);
    expect(differences).toEqual(expect.arrayContaining([
      { kind: "plug", item: "helmet", current: MOD_FINDER, wanted: MOD_FONT_3 },
      { kind: "plug", item: "helmet", current: MOD_FONT_3, wanted: MOD_FINDER },
    ]));
  });

  test("a leftover mod the loadout clears, and a subclass plug", () => {
    const slot = matchingSlot();
    slot.items[0].plugs = { ...slot.items[0].plugs, 2: MOD_FONT_3 };
    slot.items.find((i) => i.itemInstanceId === "sub-arc")!.plugs = { 0: 301, 5: 101, 7: 201 };
    expect(explain(slot, makeLoadout()).differences).toEqual([
      { kind: "plug", item: "helmet", current: MOD_FONT_3 },
      { kind: "plug", item: "subclass", current: 301, wanted: 302 },
    ]);
  });

  test("artifact perks that swap sockets still match", () => {
    const saved = makeLoadout();
    const art = saved.loadout.equipped.find((e) => e.hash === ART_HASH)!;
    art.socketOverrides = { 0: ART_PERK_1, 1: ART_PERK_2 };
    const slot = matchingSlot();
    slot.items.find((i) => i.itemInstanceId === "art-1")!.plugs = { 0: ART_PERK_2, 1: ART_PERK_1 };
    // compileLoadout keeps each perk in the socket it already holds, so a swap is no change.
    expect(explain(slot, saved)).toEqual({ kind: "exact", differences: [] });
  });

  test("why a slot can't be compared", () => {
    expect(explain(matchingSlot({ empty: true, items: [] }), makeLoadout()).differences).toEqual([{ kind: "empty" }]);
    const noHelmet = matchingSlot();
    noHelmet.items = noHelmet.items.filter((i) => i.itemInstanceId !== "armor-helmet");
    expect(explain(noHelmet, makeLoadout()).differences).toEqual([{ kind: "missing", item: "helmet" }]);
    const noSubclassPlugs = matchingSlot();
    delete noSubclassPlugs.items.find((i) => i.itemInstanceId === "sub-arc")!.plugs;
    expect(explain(noSubclassPlugs, makeLoadout()).differences).toEqual([{ kind: "unrecorded", item: "subclass" }]);
    const noSubclass = matchingSlot();
    noSubclass.items = noSubclass.items.filter((i) => i.itemInstanceId !== "sub-arc");
    expect(explain(noSubclass, makeLoadout()).differences).toEqual([{ kind: "missing", item: "subclass" }]);
  });
});

describe("planSetSlots after a reorder", () => {
  const other: SlotIdentifiers = { nameHash: 11, iconHash: 12, colorHash: 13 };
  // Slots 1 and 3 hold Thundercrash; slot 2 holds Fist of Havoc under its own labels.
  const havoc = { 0: 301, 5: 101, 7: 201 };
  const havocSlot = matchingSlot({ index: 1, ...other });
  havocSlot.items.find((i) => i.itemInstanceId === "sub-arc")!.plugs = havoc;
  const havocLoadout = makeLoadout();
  havocLoadout.id = "l2";
  havocLoadout.loadout.equipped.find((e) => e.hash === STRIKER)!.socketOverrides = havoc;
  const set: ActivitySet = {
    id: "s",
    name: "Raid",
    characterId: CHAR,
    classType: 0,
    slots: [
      { index: 0, loadoutId: "l1", labels },
      { index: 1, loadoutId: "l2", labels: other },
      { index: 2, loadoutId: "l1", labels },
    ],
  };
  const slots = [matchingSlot(), havocSlot, matchingSlot({ index: 2 })];
  const plan = (planned: ActivitySet, inGameSlots = slots) =>
    planSetSlots({
      set: planned,
      loadouts: [makeLoadout(), havocLoadout],
      inGame: {
        slots: inGameSlots,
        identifiers: {
          names: [{ hash: 1, name: "A" }, { hash: 11, name: "B" }],
          icons: [{ hash: 2, path: "" }, { hash: 12, path: "" }],
          colors: [{ hash: 3, path: "" }, { hash: 13, path: "" }],
        },
      } as never,
      armory: {
        characters: [character],
        pieces,
        weapons: [weapon],
        fashionUnlocks: new Set([SHADER_A, ORNAMENT_A]),
      } as unknown as Armory,
      character,
      manifest,
      forceAll: false,
    });

  test("only the two swapped slots are re-applied, with the labels that moved along", () => {
    expect(plan(set).map((p) => p.kind)).toEqual(["exact", "exact", "exact"]);
    const swapped = plan(withSlotMoved(set, 0, 1, (s) => s.labels));
    expect(swapped.map((p) => p.kind)).toEqual(["apply", "apply", "exact"]);
    expect(swapped[0]).toMatchObject({ saved: { id: "l2" }, identifiers: other });
    expect(swapped[1]).toMatchObject({ saved: { id: "l1" }, identifiers: labels });
  });

  test("once the game holds the new order, every slot matches", () => {
    const applied = [{ ...havocSlot, index: 0 }, matchingSlot({ index: 1 }), slots[2]];
    expect(plan(withSlotMoved(set, 0, 1, (s) => s.labels), applied).map((p) => p.kind)).toEqual(["exact", "exact", "exact"]);
  });
});

describe("strict saved contents", () => {
  test("9/10 helmet must move an unpinned stat to fit the third helmet mod", () => {
    const armor = pieces.map((p, i) => ({
      ...p,
      armorSockets: i ? p.armorSockets!.slice(0, 1) : [...p.armorSockets!, { ...p.armorSockets![2], index: 3 }],
    }));
    const saved = makeLoadout({ pinned: false, mods: [MOD_STAT_3, MOD_FONT_3, MOD_FONT_3, MOD_FONT_3] });
    const slot = matchingSlot();
    Object.assign(slot.items[0].plugs!, { 2: MOD_FONT_3, 3: E_SLOT });
    expect(classify(slot, saved, labels, armor)).toBe("apply");
    Object.assign(slot.items[0].plugs!, { 0: E_GEN, 3: MOD_FONT_3 });
    slot.items[1].plugs![0] = MOD_STAT_3;
    expect(classify(slot, saved, labels, armor)).toBe("exact");
  });

  test("a pinned mod cannot move silently to a piece with more energy", () => {
    const armor = pieces.map((p, i) => i ? p : { ...p, energy: { capacity: 3, used: 0 } });
    const slot = matchingSlot();
    slot.items[0].plugs![0] = E_GEN;
    slot.items[1].plugs![0] = MOD_STAT_3;
    expect(classify(slot, makeLoadout(), labels, armor)).toBe("apply");
  });

  test("an explicit fragment clear requires a recorded empty", () => {
    const saved = makeLoadout();
    saved.loadout.equipped.find(e => e.hash === STRIKER)!.socketOverrides![8] = 91;
    const slot = matchingSlot();
    expect(classify(slot, saved)).toBe("apply");
    slot.items.find(i => i.itemHash === STRIKER)!.plugs![8] = 91;
    expect(classify(slot, saved)).toBe("exact");
  });

  test.each([true, false])("blocks unsupported weapon plugs even with forceAll=%s", forceAll => {
    const saved = makeLoadout({ withWeapon: true });
    saved.loadout.equipped.find(e => e.hash === 700)!.socketOverrides = { 2: 900 };
    expect(planSetSlots({
      set: { id: "s", name: "Raid", characterId: CHAR, classType: 0, slots: [{ index: 0, loadoutId: saved.id, labels }] },
      loadouts: [saved], inGame: { slots: [matchingSlot()], identifiers: {
        names: [{ hash: 1, name: "A" }], icons: [{ hash: 2, path: "" }], colors: [{ hash: 3, path: "" }],
      } }, armory: { pieces, weapons: [weapon], characters: [character] } as unknown as Armory, character, manifest, forceAll,
    })[0]).toMatchObject({ kind: "blocked", reason: expect.stringContaining("unsupported") });
  });
});

describe("activity set preflight and readback", () => {
  const inGame = { slots: [matchingSlot()], identifiers: {
    names: [{ hash: 1, name: "A" }], icons: [{ hash: 2, path: "" }], colors: [{ hash: 3, path: "" }],
  } };
  const planFor = (saved: SavedLoadout, armory: Armory) => {
    const [plan] = planSetSlots({
      set: { id: "s", name: "Raid", characterId: CHAR, classType: 0, slots: [{ index: 0, loadoutId: saved.id, labels }] },
      loadouts: [saved], inGame, armory, character, manifest, forceAll: false,
    });
    if (plan.kind === "blocked") throw new Error(plan.reason);
    return plan;
  };

  test("a matching inactive mod on Rain of Fire warns without blocking update or final wear", () => {
    const saved = makeLoadout({ mods: [MOD_FONT_3], withFashion: false, withSubclass: false, withArtifact: false });
    const warlock = { ...character, classType: 2, subclassItems: [] };
    saved.loadout.classType = warlock.classType;
    saved.modPlacement = { "armor-legs": { 2: MOD_FONT_3 } };
    const armor = pieces.map(p => p.slot !== "legs" ? p : {
      ...p, name: "Rain of Fire", isExotic: true, energy: { capacity: 10, used: 3 },
      armorSockets: p.armorSockets!.map(s => s.index === 2 ? { ...s, plugHash: MOD_FONT_3, disabled: true } : s),
    });
    const armory = { pieces: armor.map(p => ({ ...p, classType: 2 })), characters: [warlock] };
    const [plan] = planSetSlots({
      set: { id: "s", name: "Raid", characterId: CHAR, classType: 2, slots: [{ index: 1, loadoutId: saved.id, labels }] },
      loadouts: [saved], inGame: { ...inGame, slots: [matchingSlot({ index: 1 })] },
      armory, character: warlock, manifest, forceAll: false,
    });
    if (plan.kind === "blocked") throw new Error(plan.reason);
    expect(plan.kind).toBe("apply");
    expect(disabledModWarnings(plan.compiled, manifest)).toEqual(["Rain of Fire mod slot 3 already holds Font Mod, but its effect may be inactive."]);
    expect(plan.compiled.plan.plugs).toEqual([]);
    expect(wearing(plan, armory, CHAR, manifest)).toBe(true);
    const missing = armory.pieces.map(p => p.slot === "legs" ? { ...p, armorSockets: pieces[3].armorSockets } : p);
    expect(wearing(plan, { ...armory, pieces: missing }, CHAR, manifest)).toBe(false);
  });

  test("partial armor is blocked before rotation can require a legendary replacement", () => {
    const saved = makeLoadout();
    saved.loadout.equipped = saved.loadout.equipped.filter(item => item.id !== "armor-helmet");
    const armor = pieces.map(p => ({ ...p, isExotic: p.slot === "chest" }));
    expect(planSetSlots({
      set: { id: "s", name: "Raid", characterId: CHAR, classType: 0, slots: [{ index: 0, loadoutId: saved.id, labels }] },
      loadouts: [saved], inGame, armory: { pieces: armor, characters: [character] }, character, manifest, forceAll: true,
    })[0]).toMatchObject({ kind: "blocked", reason: "Choose all five armor pieces first" });
  });

  test("Spire to Default updates 1–8 and preserves 9–14 and 17 with the matching weapon vaulted", () => {
    const saved = makeLoadout({ withWeapon: true });
    const indices = [...Array.from({ length: 14 }, (_, index) => index), 16];
    const slots = indices.map(index => {
      const slot = matchingSlot({ index });
      // Spire changed only the first eight slots to a different copy of the same gun.
      if (index < 8) slot.items.find(item => item.itemInstanceId === weapon.instanceId)!.itemInstanceId = "other-copy";
      return slot;
    });
    const armory: Armory = {
      pieces, characters: [character], fashionUnlocks: new Set([SHADER_A, ORNAMENT_A]),
      weapons: [{ ...weapon, instanceId: "other-copy" }, { ...weapon, location: "vault", characterId: undefined }],
    };
    const plans = planSetSlots({
      set: { id: "s", name: "Default", characterId: CHAR, classType: 0,
        slots: indices.map(index => ({ index, loadoutId: saved.id, labels })) },
      loadouts: [saved], inGame: { ...inGame, slots }, armory, character, manifest, forceAll: false,
    });
    expect(plans.filter(p => p.kind === "apply").map(p => p.index + 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(plans.filter(p => p.kind === "exact").map(p => p.index + 1)).toEqual([9, 10, 11, 12, 13, 14, 17]);
  });

  test("a weapon worn elsewhere reaches staging whether named or inherited from the final slot", () => {
    const other = { ...weapon, characterId: "2", isExotic: true };
    const armory = { pieces, characters: [character], weapons: [other], fashionUnlocks: new Set([SHADER_A, ORNAMENT_A]) };
    for (const withWeapon of [true, false]) {
      const plan = planFor(makeLoadout({ withWeapon }), armory);
      expect(plan.kind).toBe("exact");
      expect(planSetStaging([plan], CHAR, new QueryClient(), [other]).reserved).toContain(other.instanceId);
      const resave = planSetStaging([{ ...plan, kind: "apply" }], CHAR, new QueryClient(), [other]);
      expect(resave.reserved.includes(other.instanceId)).toBe(withWeapon);
    }
  });

  test("reserves and plans capacity for the legendary needed before a cross-slot exotic swap", () => {
    const saved = makeLoadout({ withWeapon: true });
    const armory = { pieces, characters: [character], weapons: [
      { ...weapon, instanceId: "old", isExotic: true },
      { ...weapon, slot: "energy", location: "inventory", isExotic: true },
      { ...weapon, instanceId: "spare", name: "Replacement", location: "vault", characterId: undefined },
    ] } as Armory;
    const plan = planFor(saved, armory);
    expect(plan.gear.map(m => m.name)).toContain("Replacement");
    const staging = planSetStaging([plan], CHAR, new QueryClient());
    expect(staging.reserved).toContain("spare");
    // Even with every named item on character, capacity must be checked.
    expect(staging.left).toEqual([{ reason: "Refresh your inventory before moving gear" }]);
  });

  test.each([true, false])("a matching pre-restore profile is insufficient, newer response available = %s", async fresh => {
    vi.useFakeTimers();
    try {
      const armory = { pieces, weapons: [weapon], characters: [character] } as Armory;
      const saved = makeLoadout({ mods: [], pinned: false, withFashion: false, withSubclass: false, withArtifact: false });
      const plan = planFor(saved, armory);
      expect(wearing(plan, armory, CHAR, manifest)).toBe(true);
      const receivedAt = Date.now();
      const serverNow = receivedAt + 60_000;
      const refresh = vi.fn(async () => ({
        data: armory, isSuccess: true, error: null,
        mintedAt: fresh && Date.now() > receivedAt + 4000 ? serverNow + 1000 : serverNow - 1,
      }));
      const pending = verifySet(new QueryClient(), CHAR, [], armory, manifest, receivedAt - 5000, refresh,
        { plan, inGame: { ...inGame, serverNow, stamp: { started: receivedAt - 3000, receivedAt, epoch: 0, sequence: 1 } }, equippedAt: receivedAt });
      await vi.runAllTimersAsync();
      expect((await pending).worn).toBe(fresh);
      expect(refresh).toHaveBeenCalledTimes(fresh ? 4 : 5);
    } finally {
      vi.useRealTimers();
    }
  });
});
