"use client";

import { useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { FilterMultiselect } from "@/components/armor-table/filter-multiselect";
import type { FarmPanelFilters } from "@/components/farm-list/farm-list-card";
import { SetFilterMenu } from "@/components/set-menu";
import { Button } from "@/components/ui/button";
import { FACETS } from "@/lib/armor-table/facets";
import { emptyFacets, pieceMatchesFilters, type FacetFilters } from "@/lib/armor-table/filters";
import { ARMOR_FARM_FACETS, armorFarmOptions, dropMissingPicks } from "@/lib/farm-list/armor-filters";
import type { ArmorFarmEntry } from "@/lib/farm-list/types";
import type { Manifest } from "@/lib/manifest/load";

/** The Armor panel's set, slot, class and archetype filters. They last until the page is reloaded. */
export function useArmorFarmFilters(
  entries: ArmorFarmEntry[],
  manifest: Manifest | undefined,
): FarmPanelFilters<ArmorFarmEntry> {
  const [filters, setFilters] = useState(emptyFacets);
  const options = useMemo(
    () =>
      armorFarmOptions(
        entries,
        (hash) => manifest?.def("DestinyEquipableItemSetDefinition", hash)?.displayProperties?.name,
      ),
    [entries, manifest],
  );
  const current = dropMissingPicks(filters, options);
  if (current !== filters) setFilters(current);

  const active = ARMOR_FARM_FACETS.some((key) => current[key].length > 0);
  const set = (picked: Partial<FacetFilters>) => setFilters((f) => ({ ...f, ...picked }));
  return {
    matches: (entry) => pieceMatchesFilters(entry, undefined, current),
    controls: (
      <div role="group" aria-label="Armor filters" className="flex flex-wrap items-center gap-2">
        <SetFilterMenu
          options={options.setHashes}
          value={current.setHashes}
          onChange={(setHashes) => set({ setHashes })}
          className="max-w-56"
        />
        <FilterMultiselect
          {...FACETS.slots}
          options={options.slots}
          value={current.slots}
          onChange={(slots) => set({ slots })}
          className="max-w-56"
        />
        <FilterMultiselect
          {...FACETS.classes}
          options={options.classes}
          value={current.classes}
          onChange={(classes) => set({ classes })}
          className="max-w-56"
        />
        <FilterMultiselect
          {...FACETS.archetypes}
          options={options.archetypes}
          value={current.archetypes}
          onChange={(archetypes) => set({ archetypes })}
          className="max-w-56"
        />
        {active && (
          <Button type="button" variant="outline" className="shrink-0" onClick={() => setFilters(emptyFacets())}>
            <HugeiconsIcon icon={Cancel01Icon} data-icon="inline-start" aria-hidden />
            Clear all
          </Button>
        )}
      </div>
    ),
  };
}
