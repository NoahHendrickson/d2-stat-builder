"use client";

import { useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { FacetFilterMenu, type FacetFilterState } from "@/components/armor-table/facet-filter-menu";
import type { FarmPanelFilters } from "@/components/farm-list/farm-list-card";
import { useSetMenuList } from "@/components/set-menu";
import { Button } from "@/components/ui/button";
import { FACETS } from "@/lib/armor-table/facets";
import { emptyFacets, pieceMatchesFilters } from "@/lib/armor-table/filters";
import {
  ARMOR_FARM_FACETS,
  armorFarmOptions,
  dropMissingPicks,
  type ArmorFarmFacet,
} from "@/lib/farm-list/armor-filters";
import type { ArmorFarmEntry } from "@/lib/farm-list/types";
import type { Manifest } from "@/lib/manifest/load";

/**
 * The Armor panel's set, slot, class and archetype filters. They last until the page is
 * reloaded, or until a new drop they'd hide: the page counts it as seen, so it has to show.
 */
export function useArmorFarmFilters(
  entries: ArmorFarmEntry[],
  fresh: ReadonlySet<string> | null,
  manifest: Manifest | undefined,
): FarmPanelFilters<ArmorFarmEntry> {
  const [filters, setFilters] = useState(emptyFacets);
  const groupRef = useRef<HTMLDivElement>(null);
  const setMenuList = useSetMenuList();
  const options = useMemo(() => armorFarmOptions(entries, manifest), [entries, manifest]);
  const current = dropMissingPicks(filters, options);
  if (current !== filters) setFilters(current);
  const matches = (entry: ArmorFarmEntry) => pieceMatchesFilters(entry, undefined, current);
  // Only as a drop turns up: after that, filtering it away is the player's choice.
  const [knownFresh, setKnownFresh] = useState(fresh);
  if (fresh !== knownFresh) {
    setKnownFresh(fresh);
    if (entries.some((e) => fresh?.has(e.id) && !knownFresh?.has(e.id) && !matches(e))) setFilters(emptyFacets());
  }

  const menus: FacetFilterState<ArmorFarmFacet> = {
    specs: {
      setHashes: { ...FACETS.setHashes, options: options.setHashes, ...setMenuList },
      slots: { ...FACETS.slots, options: options.slots },
      classes: { ...FACETS.classes, options: options.classes },
      archetypes: { ...FACETS.archetypes, options: options.archetypes },
    },
    facets: current,
    onFacetChange: (key, value) => setFilters((f) => ({ ...f, [key]: value })),
  };
  return {
    matches,
    controls: (
      <div
        ref={groupRef}
        role="group"
        aria-label="Armor filters"
        tabIndex={-1}
        className="flex flex-wrap items-center gap-2 outline-none"
      >
        {ARMOR_FARM_FACETS.map((facet) => (
          <FacetFilterMenu key={facet} facet={facet} filters={menus} className="max-w-56" />
        ))}
        {ARMOR_FARM_FACETS.some((facet) => current[facet].length > 0) && (
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            onClick={() => {
              setFilters(emptyFacets());
              // This button is about to go; keep the keyboard's place.
              groupRef.current?.focus();
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} data-icon="inline-start" aria-hidden />
            Clear all
          </Button>
        )}
      </div>
    ),
  };
}
