// Perk names per item for the manager search: a weapon's frame, every perk it rolled
// (not just the ones selected), and its mods; for other gear, whatever is plugged.
// Origin traits are also kept on their own for `origin:`, and the two trait columns for
// `perkcombo:`.
// Built lazily, item by item, the first time a search needs them.
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { ITEM_TYPE_WEAPON } from "../bungie/item-state";
import type { InventoryItem } from "./build";
import { finderPerkColumns, leftColumn, rightColumn } from "./perk-finder";
import { weaponRollHashes } from "./weapon-details";

const NONE: readonly string[] = [];
/** A weapon's left and right trait columns, each the lower-case perk names it rolled. */
export type TraitColumns = readonly [left: readonly string[], right: readonly string[]];
const NO_TRAITS: TraitColumns = [NONE, NONE];

interface ItemPerks {
  perks: readonly string[];
  origins: readonly string[];
  traits: TraitColumns;
}
const EMPTY: ItemPerks = { perks: NONE, origins: NONE, traits: NO_TRAITS };

export interface PerkLookup {
  /** Lower-case perk names on the item. */
  perks(item: InventoryItem): readonly string[];
  /** Lower-case origin trait names a weapon has (one, or two on newer weapons). */
  origins(item: InventoryItem): readonly string[];
  /** A weapon's left and right trait columns (none on other gear). */
  traits(item: InventoryItem): TraitColumns;
}

export const NO_PERKS: PerkLookup = { perks: () => NONE, origins: () => NONE, traits: () => NO_TRAITS };

export function createPerkLookup(profile: DestinyProfileResponse, manifest: Manifest): PerkLookup {
  const cache = new Map<string, ItemPerks>();
  const names = new Map<number, string>();
  const nameOf = (hash: number) => {
    let name = names.get(hash);
    if (name === undefined) {
      const def = manifest.def("DestinyInventoryItemDefinition", hash);
      name = (def?.displayProperties?.name || "Unknown").toLowerCase();
      names.set(hash, name);
    }
    return name;
  };
  const lookup = (item: InventoryItem): ItemPerks => {
    const id = item.instanceId;
    if (!id) return EMPTY;
    let entry = cache.get(id);
    if (entry) return entry;
    if (item.itemType === ITEM_TYPE_WEAPON) {
      const roll = weaponRollHashes(profile, manifest, id);
      const columns = finderPerkColumns(roll);
      const perks = roll.frame ? [nameOf(roll.frame)] : [];
      const origins: string[] = [];
      let left = NONE;
      let right = NONE;
      for (const column of roll.columns) {
        const options = column.options.map(nameOf);
        perks.push(...options);
        if (column.origin) origins.push(...options);
        if (column === columns[leftColumn]) left = options;
        if (column === columns[rightColumn]) right = options;
      }
      for (const mod of roll.mods) perks.push(nameOf(mod.hash));
      entry = { perks, origins, traits: [left, right] };
    } else {
      const perks = (profile.itemComponents?.sockets?.data?.[id]?.sockets ?? []).flatMap((s) => {
        const name = s.plugHash
          ? manifest.def("DestinyInventoryItemDefinition", s.plugHash)?.displayProperties?.name
          : undefined;
        return name ? [name.toLowerCase()] : [];
      });
      entry = { perks, origins: NONE, traits: NO_TRAITS };
    }
    cache.set(id, entry);
    return entry;
  };
  return {
    perks: (item) => lookup(item).perks,
    origins: (item) => lookup(item).origins,
    traits: (item) => lookup(item).traits,
  };
}
