"use client";

import type { QueryClient } from "@tanstack/react-query";
import { staticJsonQueryOptions, useStaticJson } from "@/lib/use-static-json";
import { createWeaponCatalog } from "./catalog";
import { expandWeaponIndex, type CompactWeaponIndex } from "./transport";

const WEAPON_CATALOG_CONFIG = {
  key: "weapon-catalog",
  urls: ["/data/weapons.json"],
  what: "Weapon catalog",
  revalidateInDev: true,
  parse: (json: unknown) => createWeaponCatalog(expandWeaponIndex(json as CompactWeaponIndex)),
} as const;

export function useWeaponCatalog() {
  return useStaticJson(WEAPON_CATALOG_CONFIG);
}

/** Warm the weapon catalog in idle time so the first visit to /weapons opens instantly. */
export function prefetchWeaponCatalog(queryClient: QueryClient): Promise<void> {
  return queryClient.prefetchQuery(staticJsonQueryOptions(WEAPON_CATALOG_CONFIG));
}
