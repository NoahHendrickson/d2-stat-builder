// The Farm list's armor filters: the armor table's facets and matching, with menus that
// offer only what's on the list.
// Pure — runtime imports stay relative so it runs under vitest.
import { CLASS_OPTIONS, SLOT_OPTIONS } from "../armor-table/facets";
import type { FacetFilters, FacetValue } from "../armor-table/filters";
import type { FilterOption } from "../armor-table/pinned";
import type { ArmorFarmEntry } from "./types";

/** The armor table facets the Farm list filters by, in menu order. */
export const ARMOR_FARM_FACETS = ["setHashes", "slots", "classes", "archetypes"] as const;
type ArmorFarmFacet = (typeof ARMOR_FARM_FACETS)[number];

export type ArmorFarmOptions = { [K in ArmorFarmFacet]: FilterOption<FacetValue<K>>[] };

/**
 * Each menu's options: the values on the list. An entry can lack its set's name; another
 * entry's name for the set does, else `setName`'s.
 */
export function armorFarmOptions(
  entries: readonly ArmorFarmEntry[],
  setName: (setHash: number) => string | undefined,
): ArmorFarmOptions {
  const slots = new Set(entries.map((e) => e.slot));
  const classes = new Set(entries.map((e) => e.classType));
  const archetypes = new Set(entries.map((e) => e.archetype));
  const sets = new Map<number, { name?: string; count: number }>();
  for (const e of entries) {
    const set = sets.get(e.setHash);
    sets.set(e.setHash, { name: set?.name ?? e.setName, count: (set?.count ?? 0) + 1 });
  }
  return {
    setHashes: [...sets]
      .map(([value, { name, count }]) => ({ value, label: name ?? setName(value) ?? "Unknown set", count }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    slots: SLOT_OPTIONS.filter((o) => slots.has(o.value)),
    classes: CLASS_OPTIONS.filter((o) => classes.has(o.value)),
    archetypes: [...archetypes].sort().map((name) => ({ value: name, label: name })),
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
