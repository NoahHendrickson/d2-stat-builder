import { describe, expect, test } from "vitest";
import type { ArmorPiece } from "../armory/normalize";
import { SLOT_BUCKETS } from "../armory/stats";
import { isFashionOnly } from "./fashion";
import {
  fashionFromEquipped,
  outfitChanged,
  outfitData,
  outfitDraft,
  outfitSlotPieces,
  ownedExotics,
  type OutfitDraft,
} from "./outfits";
import { parseSavedLoadoutData, type SavedLoadout } from "./types";

const H = SLOT_BUCKETS.helmet;
const draft: OutfitDraft = { loadoutId: "dim-1", name: "  Gold  ", classType: 1, modsByBucket: { [H]: [11, 21] } };

describe("outfits", () => {
  test("a draft with fashion saves as a valid fashion-only loadout", () => {
    const data = outfitData(draft)!;
    expect(parseSavedLoadoutData(data)).toEqual(data);
    expect(isFashionOnly(data.loadout)).toBe(true);
    expect(data.loadout.name).toBe("Gold");
  });

  test("an outfit with nothing picked can't be saved", () => {
    expect(outfitData({ ...draft, modsByBucket: undefined })).toBeNull();
    expect(outfitData({ ...draft, modsByBucket: {} })).toBeNull();
  });

  test("changed: new drafts always, saved ones when name, class or fashion differ", () => {
    const saved: SavedLoadout = { ...outfitData(draft)!, id: "row", createdAt: 1, updatedAt: 1 };
    const opened = outfitDraft(saved);
    expect(outfitChanged(draft, undefined)).toBe(true);
    expect(outfitChanged(opened, saved)).toBe(false);
    expect(outfitChanged({ ...opened, name: "Gold " }, saved)).toBe(false);
    expect(outfitChanged({ ...opened, name: "Silver" }, saved)).toBe(true);
    expect(outfitChanged({ ...opened, modsByBucket: { [H]: [21] } }, saved)).toBe(true);
  });

  test("Copy from equipped takes what the character wears; any class takes shaders only", () => {
    const piece = (slot: ArmorPiece["slot"], characterId: string, orn: number, shader: number) =>
      ({
        slot,
        characterId,
        location: "equipped",
        cosmeticSockets: {
          ornament: { index: 10, plugHash: orn, emptyPlugHash: 1 },
          shader: { index: 4, plugHash: shader, emptyPlugHash: 2 },
        },
      }) as unknown as ArmorPiece;
    const pieces = [piece("helmet", "c1", 11, 21), piece("chest", "c1", 12, 22), piece("helmet", "c2", 99, 99)];
    expect(fashionFromEquipped(pieces, "c1", 1)).toEqual({ [H]: [11, 21], [SLOT_BUCKETS.chest]: [12, 22] });
    expect(fashionFromEquipped(pieces, "c1", 3)).toEqual({ [H]: [21], [SLOT_BUCKETS.chest]: [22] });
    expect(fashionFromEquipped(pieces, "nobody", 1)).toBeUndefined();
  });
});

describe("outfits built around an exotic", () => {
  const piece = (p: Partial<ArmorPiece>) => ({ location: "vault", isFestivalMask: false, ...p }) as ArmorPiece;
  const nighthawk = piece({ itemHash: 900, name: "Celestial Nighthawk", slot: "helmet", classType: 1, isExotic: true });
  const pieces = [
    nighthawk,
    { ...nighthawk, instanceId: "copy" } as ArmorPiece,
    piece({ itemHash: 901, name: "Wormhusk Crown", slot: "helmet", classType: 1, isExotic: true }),
    piece({ itemHash: 800, name: "Legend Helm", slot: "helmet", classType: 1, isExotic: false }),
    piece({ itemHash: 700, name: "Legend Chest", slot: "chest", classType: 1, isExotic: false }),
    piece({ itemHash: 902, name: "Mask", slot: "helmet", classType: 1, isExotic: true, isFestivalMask: true }),
  ];

  test("the exotic is stored as DIM's exoticArmorHash and read back", () => {
    const withExotic = { ...draft, exoticHash: 900 };
    const data = outfitData(withExotic)!;
    expect(data.loadout.parameters.exoticArmorHash).toBe(900);
    expect(isFashionOnly(data.loadout)).toBe(true);
    const saved: SavedLoadout = { ...data, id: "row", createdAt: 1, updatedAt: 1 };
    expect(outfitDraft(saved).exoticHash).toBe(900);
    expect(outfitChanged({ ...outfitDraft(saved), exoticHash: 901 }, saved)).toBe(true);
    expect(outfitData(draft)!.loadout.parameters).not.toHaveProperty("exoticArmorHash");
  });

  test("ownedExotics lists each exotic once, masks left out", () => {
    expect(ownedExotics(pieces).map((e) => e.name)).toEqual(["Celestial Nighthawk", "Wormhusk Crown"]);
  });

  test("the exotic's slot reads its options from the exotic; other slots from legendaries", () => {
    const exotic = { itemHash: 900, slot: "helmet" as const, name: "Celestial Nighthawk" };
    expect(outfitSlotPieces(pieces, "helmet", exotic).map((p) => p.itemHash)).toEqual([900, 900]);
    expect(outfitSlotPieces(pieces, "chest", exotic).map((p) => p.itemHash)).toEqual([700]);
    expect(outfitSlotPieces(pieces, "helmet", undefined).map((p) => p.itemHash)).toEqual([800]);
    // Nothing legendary in the slot: every piece there still says what fits.
    expect(outfitSlotPieces(pieces.slice(0, 3), "helmet", undefined)).toHaveLength(3);
  });
});

test("a legacy and an Armor 3.0 copy of one exotic are listed once, the 3.0 one kept", () => {
  const verity = (itemHash: number, gearTier?: number) =>
    ({ itemHash, name: "Verity's Brow", slot: "helmet", classType: 2, isExotic: true, isFestivalMask: false, gearTier }) as ArmorPiece;
  expect(ownedExotics([verity(1), verity(2, 5), verity(1)]).map((e) => e.itemHash)).toEqual([2]);
  expect(ownedExotics([verity(2, 5), verity(1)]).map((e) => e.itemHash)).toEqual([2]);
  // Its slot's options read every copy.
  expect(outfitSlotPieces([verity(1), verity(2, 5)], "helmet", { itemHash: 2, slot: "helmet", name: "Verity's Brow" })).toHaveLength(2);
});

test("saving keeps what the Fashion tab doesn't edit (a DIM import's notes, artifact perks…)", async () => {
  const { importedOutfitDraft } = await import("./outfits");
  const imported = {
    version: 1,
    loadout: {
      id: "dim-x",
      name: "From DIM",
      notes: "#fashion",
      classType: 1,
      equipped: [],
      unequipped: [],
      parameters: {
        mods: [],
        assumeArmorMasterwork: 3,
        exoticArmorHash: 900,
        artifactUnlocks: { unlockedItemHashes: [1], seasonNumber: 30 },
        modsByBucket: { [H]: [21] },
      },
    },
  };
  const next = importedOutfitDraft(imported);
  expect(next.id).toBeUndefined();
  expect(next.loadoutId).not.toBe("dim-x");
  const data = outfitData({ ...next, name: "Renamed" })!;
  expect(data.loadout).toMatchObject({ name: "Renamed", notes: "#fashion", equipped: [] });
  expect(data.loadout.parameters).toMatchObject({
    artifactUnlocks: { unlockedItemHashes: [1], seasonNumber: 30 },
    exoticArmorHash: 900,
    modsByBucket: { [H]: [21] },
  });
  // Taking the exotic off removes it from the row.
  expect(outfitData({ ...next, exoticHash: undefined })!.loadout.parameters).not.toHaveProperty("exoticArmorHash");
});
