"use client";

import { useMemo } from "react";
import type { Manifest } from "@/lib/manifest/load";
import { loadoutFashion, type LoadoutFashion, type ModsByBucket } from "@/lib/loadouts/fashion";

/** A loadout's stored fashion by slot, memoized on the stored map. */
export function useLoadoutFashion(modsByBucket: ModsByBucket | undefined, manifest: Manifest): LoadoutFashion {
  return useMemo(() => loadoutFashion(manifest, modsByBucket), [modsByBucket, manifest]);
}
