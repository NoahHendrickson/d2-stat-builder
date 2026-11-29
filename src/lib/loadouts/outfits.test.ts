import { describe, expect, test } from "vitest";
import type { ArmorPiece } from "../armory/normalize";
import { SLOT_BUCKETS } from "../armory/stats";
import { isFashionOnly } from "./fashion";
import { fashionFromEquipped, outfitChanged, outfitData, outfitDraft, withOutfitClass, type OutfitDraft } from "./outfits";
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

  test("changing class keeps only the shaders", () => {
    const anyClass = withOutfitClass(draft, 3, () => ({ [H]: [21] }));
    expect(anyClass).toMatchObject({ classType: 3, modsByBucket: { [H]: [21] } });
    expect(withOutfitClass(draft, 1, () => undefined)).toBe(draft);
    expect(withOutfitClass(draft, 0, () => undefined)).not.toHaveProperty("modsByBucket");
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
