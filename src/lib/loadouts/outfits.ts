// Outfits: the Fashion tab's loadouts with no items, only fashion (see isFashionOnly).
// An outfit is built around an exotic: the player picks one, then the rest of the look.
// It's stored as DIM's own `parameters.exoticArmorHash`, so the row still holds no items.
// Runtime imports are relative so the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import { ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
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
  /** The exotic armor the outfit is built around; absent for one without (e.g. shaders only). */
  exoticHash?: number;
  modsByBucket?: ModsByBucket;
  /**
   * The row it came from, so a save keeps what the Fashion tab doesn't edit (a DIM
   * loadout's notes, artifact perks, stat constraints…).
   */
  base?: SavedLoadoutData;
}

/** An outfit's row as a draft to edit; `id` is the saved row's (none for an import). */
export function outfitDraft(data: SavedLoadoutData, id?: string): OutfitDraft {
  const { loadout } = data;
  return {
    ...(id ? { id } : {}),
    loadoutId: loadout.id,
    name: loadout.name,
    classType: loadout.classType,
    ...(loadout.parameters.exoticArmorHash ? { exoticHash: loadout.parameters.exoticArmorHash } : {}),
    ...(loadout.parameters.modsByBucket ? { modsByBucket: loadout.parameters.modsByBucket } : {}),
    base: data,
  };
}

const savedDraftCache = new WeakMap<SavedLoadout, OutfitDraft>();

/** A saved outfit as a draft (cached by `SavedLoadout` identity so memoized cards keep stable props). */
export function savedOutfitDraft(saved: SavedLoadout): OutfitDraft {
  let draft = savedDraftCache.get(saved);
  if (!draft) {
    draft = outfitDraft(saved, saved.id);
    savedDraftCache.set(saved, draft);
  }
  return draft;
}

/** A shared or imported outfit as a new draft, with its own loadout id. */
export function importedOutfitDraft(data: SavedLoadoutData): OutfitDraft {
  return { ...outfitDraft(data), loadoutId: crypto.randomUUID() };
}

/**
 * The row to store for a draft: the row it came from (anything the tab doesn't edit stays),
 * with the draft's name, class, exotic and fashion, and no items or mods. Null while it has
 * no fashion: an empty outfit isn't one.
 */
export function outfitData(draft: OutfitDraft): SavedLoadoutData | null {
  if (!draft.modsByBucket || Object.keys(draft.modsByBucket).length === 0) return null;
  const base = draft.base;
  const parameters = {
    ...base?.loadout.parameters,
    mods: [],
    assumeArmorMasterwork: base?.loadout.parameters.assumeArmorMasterwork ?? ASSUME_MASTERWORK_ALL,
    modsByBucket: draft.modsByBucket,
  };
  if (draft.exoticHash) parameters.exoticArmorHash = draft.exoticHash;
  else delete parameters.exoticArmorHash;
  return {
    version: LOADOUT_SCHEMA_VERSION,
    loadout: {
      ...base?.loadout,
      id: draft.loadoutId,
      name: draft.name.trim().slice(0, MAX_NAME_LENGTH) || "Outfit",
      classType: draft.classType,
      equipped: [],
      unequipped: [],
      parameters,
    },
  };
}

/** Did the draft change from what's saved? A new draft always counts as changed. */
export function outfitChanged(draft: OutfitDraft, saved: SavedLoadout | undefined): boolean {
  if (!saved) return true;
  const before = savedOutfitDraft(saved);
  return (
    draft.name.trim() !== before.name ||
    draft.classType !== before.classType ||
    draft.exoticHash !== before.exoticHash ||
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

/** An exotic the player owns, as something to build an outfit around. */
export interface OutfitExotic {
  itemHash: number;
  name: string;
  icon?: string;
  slot: ArmorSlot;
  classType: number;
}

/** One exotic, whatever copy: a legacy and an Armor 3.0 version share a name and class. */
const exoticKey = (e: { name: string; classType: number }) => `${e.classType}|${e.name}`;

/**
 * Every exotic armor piece the player owns, once per exotic, by class, slot, then name.
 * Legacy (Armor 2.0) and Armor 3.0 copies of one exotic are one entry: the 3.0 one when
 * both are owned (it has a gear tier); their ornaments are the same.
 */
export function ownedExotics(pieces: readonly ArmorPiece[]): OutfitExotic[] {
  const seen = new Map<string, { exotic: OutfitExotic; current: boolean }>();
  for (const p of pieces) {
    if (!p.isExotic || p.isFestivalMask) continue;
    const key = exoticKey(p);
    const current = p.gearTier !== undefined;
    const had = seen.get(key);
    if (had && (had.current || !current)) continue;
    seen.set(key, {
      exotic: { itemHash: p.itemHash, name: p.name, icon: p.icon, slot: p.slot, classType: p.classType },
      current,
    });
  }
  return [...seen.values()].map((e) => e.exotic).sort(
    (a, b) =>
      a.classType - b.classType ||
      ARMOR_SLOTS.indexOf(a.slot) - ARMOR_SLOTS.indexOf(b.slot) ||
      a.name.localeCompare(b.name),
  );
}

/**
 * The pieces whose sockets say what fits one slot of an outfit. In the exotic's slot,
 * that's the exotic itself (so its ornaments are offered); in every other slot it's the
 * class's legendary pieces, since only one exotic can be worn. Falls back to every piece
 * in the slot when there's no such piece to read.
 */
export function outfitSlotPieces(
  pieces: readonly ArmorPiece[],
  slot: ArmorSlot,
  exotic: Pick<OutfitExotic, "itemHash" | "slot" | "name"> | undefined,
): ArmorPiece[] {
  const inSlot = pieces.filter((p) => p.slot === slot);
  const chosen =
    exotic && exotic.slot === slot
      ? inSlot.filter((p) => p.itemHash === exotic.itemHash || (p.isExotic && p.name === exotic.name))
      : inSlot.filter((p) => !p.isExotic);
  return chosen.length > 0 ? chosen : inSlot;
}

/** The exotic the character wears now, if any. */
export function wornExotic(pieces: readonly ArmorPiece[], characterId: string): ArmorPiece | undefined {
  return pieces.find((p) => p.isExotic && p.location === "equipped" && p.characterId === characterId);
}
