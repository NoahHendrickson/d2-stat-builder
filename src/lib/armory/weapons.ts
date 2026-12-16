// The player's weapons, as far as saved loadouts need them: which slot each goes in,
// where it sits, and enough to draw it. Armor has its own (much richer) model in
// normalize.ts; this stays lean because a loadout only names and equips a weapon.
//
// Runtime imports are relative so the module runs under vitest.
import type { DestinyItemComponent, DestinyProfileResponse } from "bungie-api-ts/destiny2";
import { POSTMASTER_BUCKET } from "../bungie/constants";
import { ITEM_STATE_LOCKED, ITEM_STATE_MASTERWORK, NOT_TRANSFERRABLE } from "../bungie/item-state";
import type { Manifest } from "../manifest/load";
import { weaponRollHashes } from "../inventory/weapon-details";
import { itemWatermark, type ArmorLocation } from "./normalize";
import { TIER_EXOTIC, WEAPON_BUCKETS, type WeaponSlot } from "./stats";

// The slots and their buckets live with the armor ones in stats.ts, which has no imports
// (the popularity crawl reads them without this module's).
export { WEAPON_BUCKETS, WEAPON_SLOT_BUCKETS, WEAPON_SLOTS, type WeaponSlot } from "./stats";
export const WEAPON_SLOT_LABELS: Record<WeaponSlot, string> = {
  kinetic: "Kinetic",
  energy: "Energy",
  power: "Power",
};

/**
 * A weapon's roll as plug hashes, for the picker to show on demand. Hashes keep it
 * light across a whole vault; names and icons come from the manifest when drawn.
 */
export interface WeaponPerks {
  /** Barrel through origin trait: the perk in the socket, and every perk it rolled with. */
  columns: { current: number; options: number[] }[];
}

/** One owned weapon instance. */
export interface LoadoutWeapon {
  instanceId: string;
  itemHash: number;
  name: string;
  icon?: string;
  watermark?: string;
  /** e.g. "Hand Cannon". */
  typeName: string;
  /** From the definition's bucket, so a vaulted weapon still knows its slot. */
  slot: WeaponSlot;
  isExotic: boolean;
  power?: number;
  /** Tier 1–5, when Bungie reports one. */
  gearTier?: number;
  masterworked?: boolean;
  location: ArmorLocation;
  characterId?: string;
  locked?: boolean;
  classType?: number;
  transferable?: boolean;
  /** Sitting in the postmaster: listed under `inventory`, but not transferable. */
  postmaster?: boolean;
  /** Absent when Bungie sent no sockets for it (or on an armory cached before perks). */
  perks?: WeaponPerks;
}


/** The slot a weapon definition equips in; undefined for anything that isn't a weapon. */
export function weaponSlotOfHash(
  manifest: Pick<Manifest, "def">,
  itemHash: number | undefined,
): WeaponSlot | undefined {
  const bucket = manifest.def("DestinyInventoryItemDefinition", itemHash)?.inventory?.bucketTypeHash;
  return bucket === undefined ? undefined : WEAPON_BUCKETS[bucket];
}

/** Every weapon on the account (equipped + inventory + vault). */
export function normalizeWeapons(
  profile: DestinyProfileResponse,
  manifest: Manifest,
): LoadoutWeapon[] {
  const weapons: LoadoutWeapon[] = [];
  const instances = profile.itemComponents?.instances?.data;

  const collect = (
    items: DestinyItemComponent[] | undefined,
    location: ArmorLocation,
    characterId?: string,
  ) => {
    for (const item of items ?? []) {
      if (!item.itemInstanceId) continue;
      const def = manifest.def("DestinyInventoryItemDefinition", item.itemHash);
      const slot = WEAPON_BUCKETS[def?.inventory?.bucketTypeHash ?? 0];
      if (!def || !slot) continue;
      const instance = instances?.[item.itemInstanceId];
      const power = instance?.primaryStat?.value;
      const gearTier = instance?.gearTier;
      const watermark = itemWatermark(def, item.versionNumber);
      const { columns } = weaponRollHashes(profile, manifest, item.itemInstanceId);
      // Persist only plug hashes in the cached armory.
      const perks: WeaponPerks | undefined = columns.length
        ? { columns: columns.map(({ current, options }) => ({ current, options })) }
        : undefined;
      weapons.push({
        instanceId: item.itemInstanceId,
        itemHash: item.itemHash,
        name: def.displayProperties.name,
        ...(def.displayProperties.icon ? { icon: def.displayProperties.icon } : {}),
        ...(watermark ? { watermark } : {}),
        typeName: def.itemTypeDisplayName ?? "",
        slot,
        isExotic: def.inventory?.tierType === TIER_EXOTIC,
        ...(def.classType !== undefined && def.classType !== 3 ? { classType: def.classType } : {}),
        ...(item.transferStatus & NOT_TRANSFERRABLE ? { transferable: false } : {}),
        ...(typeof power === "number" ? { power } : {}),
        ...(typeof gearTier === "number" && gearTier >= 1 && gearTier <= 5 ? { gearTier } : {}),
        ...((item.state ?? 0) & ITEM_STATE_MASTERWORK ? { masterworked: true } : {}),
        location,
        ...(characterId ? { characterId } : {}),
        ...((item.state ?? 0) & ITEM_STATE_LOCKED ? { locked: true } : {}),
        ...(item.bucketHash === POSTMASTER_BUCKET ? { postmaster: true } : {}),
        ...(perks ? { perks } : {}),
      });
    }
  };

  for (const [charId, comp] of Object.entries(profile.characterEquipment?.data ?? {})) {
    collect(comp.items, "equipped", charId);
  }
  for (const [charId, comp] of Object.entries(profile.characterInventories?.data ?? {})) {
    collect(comp.items, "inventory", charId);
  }
  collect(profile.profileInventory?.data?.items, "vault");
  return weapons;
}
