// How many different items an activity set's loadouts use in each armor and weapon slot.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import {
  ARMOR_BUCKETS,
  ARMOR_SLOTS,
  WEAPON_BUCKETS,
  WEAPON_SLOTS,
  type ArmorSlot,
  type WeaponSlot,
} from "../armory/stats";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import type { SavedLoadout } from "./types";

export type SetGearCounts = Record<ArmorSlot | WeaponSlot, number>;

/**
 * The distinct items `set`'s loadouts equip, per slot: a helmet three slots share counts
 * once. An item is told apart by its instance id, or its hash when the loadout has no id.
 * Its slot comes from its definition, else from the armory (a piece the manifest doesn't
 * know yet). Deleted loadouts and anything that isn't armor or a weapon are left out.
 */
export function setGearCounts(
  set: ActivitySet,
  loadouts: readonly SavedLoadout[],
  manifest: Pick<Manifest, "def">,
  pieceMap: ReadonlyMap<string, Pick<ArmorPiece, "slot">>,
): SetGearCounts {
  const seen = new Map<string, ArmorSlot | WeaponSlot>();
  for (const { loadoutId } of set.slots) {
    const saved = loadouts.find((l) => l.id === loadoutId);
    for (const { id, hash } of saved?.loadout.equipped ?? []) {
      const key = id ?? `hash:${hash}`;
      if (seen.has(key)) continue;
      const bucket = manifest.def("DestinyInventoryItemDefinition", hash)?.inventory?.bucketTypeHash ?? 0;
      const slot =
        ARMOR_BUCKETS[bucket as keyof typeof ARMOR_BUCKETS] ??
        WEAPON_BUCKETS[bucket] ??
        (id ? pieceMap.get(id)?.slot : undefined);
      if (slot) seen.set(key, slot);
    }
  }
  const counts = Object.fromEntries(
    [...ARMOR_SLOTS, ...WEAPON_SLOTS].map((s) => [s, 0]),
  ) as SetGearCounts;
  for (const slot of seen.values()) counts[slot]++;
  return counts;
}
