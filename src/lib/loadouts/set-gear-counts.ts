// How many different items an activity set's loadouts use in each armor and weapon slot.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import { ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
import { WEAPON_SLOTS, type LoadoutWeapon, type WeaponSlot } from "../armory/weapons";
import type { ActivitySet } from "./activity-sets";
import { resolveLoadout, type DefLookup } from "./resolve";
import type { SavedLoadout } from "./types";

export type SetGearCounts = Record<ArmorSlot | WeaponSlot, number>;

export interface GearLookups {
  pieceMap: ReadonlyMap<string, ArmorPiece>;
  weaponMap: ReadonlyMap<string, LoadoutWeapon>;
  manifest: DefLookup;
}

/**
 * The distinct items `set`'s loadouts equip, per slot: a helmet three slots share counts
 * once. Slots come from resolveLoadout. An item is told apart by its instance id; one saved
 * without an id is the same item as any other copy of its hash in that slot. Deleted
 * loadouts, subclasses, the artifact and items of no known slot are left out.
 */
export function setGearCounts(
  set: ActivitySet,
  loadouts: readonly SavedLoadout[],
  { pieceMap, weaponMap, manifest }: GearLookups,
): SetGearCounts {
  const byId = new Map<string, ArmorSlot | WeaponSlot>();
  // "slot:hash" of the items with an id, and of those saved without one.
  const withId = new Set<string>();
  const withoutId = new Map<string, ArmorSlot | WeaponSlot>();
  for (const { loadoutId } of set.slots) {
    const saved = loadouts.find((l) => l.id === loadoutId);
    if (!saved) continue;
    const { armor, weapons } = resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap);
    for (const { ref, slot } of [...armor, ...weapons]) {
      if (!slot) continue;
      if (ref.id === undefined) {
        withoutId.set(`${slot}:${ref.hash}`, slot);
      } else {
        byId.set(ref.id, slot);
        withId.add(`${slot}:${ref.hash}`);
      }
    }
  }
  const counts = Object.fromEntries(
    [...ARMOR_SLOTS, ...WEAPON_SLOTS].map((s) => [s, 0]),
  ) as SetGearCounts;
  for (const slot of byId.values()) counts[slot]++;
  for (const [key, slot] of withoutId) if (!withId.has(key)) counts[slot]++;
  return counts;
}
