// Outfits: the Fashion tab's loadouts with no items, only fashion (see isFashionOnly).
// Runtime imports are relative so the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import { ARMOR_SLOTS } from "../armory/stats";
import { ASSUME_MASTERWORK_ALL } from "../dim/loadout-link";
import { withSlotFashion, type ModsByBucket, type SlotFashion } from "./fashion";
import { LOADOUT_SCHEMA_VERSION, MAX_NAME_LENGTH, type SavedLoadout, type SavedLoadoutData } from "./types";

/** An outfit being edited: a saved one (with its id) or a new one. */
export interface OutfitDraft {
  /** The saved row's id; absent for a new outfit. */
  id?: string;
  /** The DIM loadout id, kept across saves. */
  loadoutId: string;
  name: string;
  /** 0–2, or 3 for any class (shaders only: ornaments are class-locked). */
  classType: number;
  modsByBucket?: ModsByBucket;
}

/** A saved outfit as a draft to edit. */
export function outfitDraft(saved: SavedLoadout): OutfitDraft {
  const { loadout } = saved;
  return {
    id: saved.id,
    loadoutId: loadout.id,
    name: loadout.name,
    classType: loadout.classType,
    ...(loadout.parameters.modsByBucket ? { modsByBucket: loadout.parameters.modsByBucket } : {}),
  };
}

/** A shared or imported outfit as a new draft. */
export function importedOutfitDraft(data: SavedLoadoutData): OutfitDraft {
  return { ...outfitDraft({ ...data, id: "", createdAt: 0, updatedAt: 0 }), id: undefined, loadoutId: crypto.randomUUID() };
}

/** The row to store for a draft. Null while it has no fashion: an empty outfit isn't one. */
export function outfitData(draft: OutfitDraft): SavedLoadoutData | null {
  if (!draft.modsByBucket || Object.keys(draft.modsByBucket).length === 0) return null;
  return {
    version: LOADOUT_SCHEMA_VERSION,
    loadout: {
      id: draft.loadoutId,
      name: draft.name.trim().slice(0, MAX_NAME_LENGTH) || "Outfit",
      classType: draft.classType,
      equipped: [],
      unequipped: [],
      parameters: {
        mods: [],
        assumeArmorMasterwork: ASSUME_MASTERWORK_ALL,
        modsByBucket: draft.modsByBucket,
      },
    },
  };
}

/** Did the draft change from what's saved? A new draft always counts as changed. */
export function outfitChanged(draft: OutfitDraft, saved: SavedLoadout | undefined): boolean {
  if (!saved) return true;
  const before = outfitDraft(saved);
  return (
    draft.name.trim() !== before.name ||
    draft.classType !== before.classType ||
    JSON.stringify(draft.modsByBucket ?? {}) !== JSON.stringify(before.modsByBucket ?? {})
  );
}

/**
 * Copy from equipped: what the character wears in every slot. An outfit for any class
 * takes the shaders only.
 */
export function fashionFromEquipped(
  pieces: readonly ArmorPiece[],
  characterId: string,
  classType: number,
): ModsByBucket | undefined {
  let out: ModsByBucket | undefined;
  for (const slot of ARMOR_SLOTS) {
    const piece = pieces.find((p) => p.location === "equipped" && p.characterId === characterId && p.slot === slot);
    const sockets = piece?.cosmeticSockets;
    if (!sockets) continue;
    const picks: SlotFashion = {};
    if (classType !== 3 && sockets.ornament?.plugHash !== undefined) picks.ornament = sockets.ornament.plugHash;
    if (sockets.shader?.plugHash !== undefined) picks.shader = sockets.shader.plugHash;
    out = withSlotFashion(out, slot, picks);
  }
  return out;
}

/** The outfit for a different class: ornaments are class-locked, so only shaders stay. */
export function withOutfitClass(draft: OutfitDraft, classType: number, shadersOnly: (m: ModsByBucket) => ModsByBucket | undefined): OutfitDraft {
  if (classType === draft.classType) return draft;
  const modsByBucket = draft.modsByBucket && shadersOnly(draft.modsByBucket);
  const next: OutfitDraft = { ...draft, classType };
  if (modsByBucket) next.modsByBucket = modsByBucket;
  else delete next.modsByBucket;
  return next;
}
