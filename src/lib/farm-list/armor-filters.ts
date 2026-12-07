// The Farm list's armor filters: the armor table's facets and matching, with menus that
// offer only what's on the list.
// Pure — runtime imports stay relative so it runs under vitest.
import type { Manifest } from "@/lib/manifest/load";
import { archetypeOptions, CLASS_OPTIONS, setOptions, SLOT_OPTIONS } from "../armor-table/facets";
import type { FacetFilters, FacetValue } from "../armor-table/filters";
import type { FilterOption } from "../armor-table/pinned";
import { armorFarmSetName } from "./armor";
import type { ArmorFarmEntry } from "./types";

/** The armor table facets the Farm list filters by, in menu order. */
export const ARMOR_FARM_FACETS = ["setHashes", "slots", "classes", "archetypes"] as const;
export type ArmorFarmFacet = (typeof ARMOR_FARM_FACETS)[number];

export type ArmorFarmOptions = { [K in ArmorFarmFacet]: FilterOption<FacetValue<K>>[] };

/** Each menu's options: the values on the list. */
export function armorFarmOptions(
  entries: readonly ArmorFarmEntry[],
  manifest: Manifest | undefined,
): ArmorFarmOptions {
  const slots = new Set(entries.map((e) => e.slot));
  const classes = new Set(entries.map((e) => e.classType));
  return {
    setHashes: setOptions(
      entries.map((e) => ({ setHash: e.setHash, name: armorFarmSetName(e, manifest) ?? "Unknown set" })),
    ),
    slots: SLOT_OPTIONS.filter((o) => slots.has(o.value)),
    classes: CLASS_OPTIONS.filter((o) => classes.has(o.value)),
    archetypes: archetypeOptions(entries.map((e) => e.archetype)),
  };
}

/**
 * The filters without picks that have left the list, so removing a set's last piece can't
 * leave a filter on that its menu no longer offers. The same object when nothing has.
 */
export function dropMissingPicks(filters: FacetFilters, options: ArmorFarmOptions): FacetFilters {
  const keep = <K extends ArmorFarmFacet>(key: K) => {
    const offered = new Set<unknown>(options[key].map((o) => o.value));
    const picked: FacetValue<K>[] = filters[key];
    return picked.filter((v) => offered.has(v));
  };
  if (ARMOR_FARM_FACETS.every((key) => keep(key).length === filters[key].length)) return filters;
  return {
    ...filters,
    setHashes: keep("setHashes"),
    slots: keep("slots"),
    classes: keep("classes"),
    archetypes: keep("archetypes"),
  };
}
