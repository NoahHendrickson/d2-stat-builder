"use client";

import { useMemo, useState } from "react";
import type { ArmorSlot } from "@/lib/armory/stats";
import type { Manifest } from "@/lib/manifest/load";
import { loadoutFashion, withSlotFashion, type ModsByBucket, type SlotFashion } from "@/lib/loadouts/fashion";
import type { SavedLoadout } from "@/lib/loadouts/types";

/** The editor's fashion row on each piece: what the loadout stores, and what's unlocked. */
export interface FashionSection {
  manifest: Manifest;
  /** Armory.fashionUnlocks. */
  unlocks?: ReadonlySet<number>;
  initial?: ModsByBucket;
  /** The Fashion tab's outfits, for Choose outfit. */
  outfits?: readonly SavedLoadout[];
}

/**
 * The loadout editor's fashion draft. `context` is stable (the piece panels stay
 * memoized), `picks(slot)` gives each panel its ornament and shader as plain hashes,
 * and `value` is what Save stores: undefined without a fashion section (keep what's
 * stored), null for none.
 */
export function useFashionEditor(section: FashionSection | undefined) {
  const [modsByBucket, setModsByBucket] = useState(section?.initial);
  const manifest = section?.manifest;
  const unlocks = section?.unlocks;
  const context = useMemo(
    () =>
      manifest && {
        manifest,
        unlocks,
        onChange: (slot: ArmorSlot, next: SlotFashion) =>
          setModsByBucket((prev) => withSlotFashion(prev, slot, next)),
      },
    [manifest, unlocks],
  );
  const bySlot = useMemo(
    () => (manifest ? loadoutFashion(manifest, modsByBucket) : {}),
    [manifest, modsByBucket],
  );
  return {
    context,
    picks: (slot: ArmorSlot): SlotFashion | undefined => bySlot[slot],
    value: section ? (modsByBucket ?? null) : undefined,
    modsByBucket,
    setModsByBucket,
  };
}
