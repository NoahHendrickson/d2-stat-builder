"use client";

import { useCallback, useMemo, useState } from "react";
import type { ArmorSlot } from "@/lib/armory/stats";
import type { Manifest } from "@/lib/manifest/load";
import type { CosmeticPiece } from "@/lib/armory/cosmetics";
import {
  copyOutfit,
  loadoutFashion,
  withSlotFashion,
  type ModsByBucket,
  type OutfitLeftOut,
  type SlotFashion,
} from "@/lib/loadouts/fashion";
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
  /** Choose outfit: copy an outfit's picks onto these pieces; returns what was left out. */
  const chooseOutfit = useCallback(
    (outfit: SavedLoadout, pieces: readonly (CosmeticPiece & { slot: ArmorSlot; name: string })[]): OutfitLeftOut[] => {
      if (!manifest) return [];
      const bySlot = new Map(pieces.map((p) => [p.slot, p]));
      const result = copyOutfit(manifest, modsByBucket, outfit.loadout.parameters.modsByBucket, (slot) => bySlot.get(slot));
      setModsByBucket(result.modsByBucket);
      return result.leftOut;
    },
    [manifest, modsByBucket],
  );
  return {
    context,
    chooseOutfit,
    picks: (slot: ArmorSlot): SlotFashion | undefined => bySlot[slot],
    value: section ? (modsByBucket ?? null) : undefined,
    modsByBucket,
    setModsByBucket,
  };
}
