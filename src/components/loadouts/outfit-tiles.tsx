"use client";

import { useMemo } from "react";
import type { Manifest } from "@/lib/manifest/load";
import { ARMOR_BUCKETS, ARMOR_SLOTS, SLOT_LABELS } from "@/lib/armory/stats";
import { isDefaultCosmetic } from "@/lib/armory/cosmetics";
import { loadoutFashion } from "@/lib/loadouts/fashion";
import { fashionOptionFor } from "@/lib/loadouts/fashion-options";
import type { SavedLoadout } from "@/lib/loadouts/types";
import { ItemIcon } from "@/components/loadouts/item-icon";
import { ArmorSlotGlyph } from "@/components/loadouts/armor-slot-glyph";
import { cn } from "@/lib/utils";

/**
 * An outfit at a glance: a column per armor slot, its ornament on top (the exotic's own
 * art in the exotic's slot when there's none, else the slot's glyph) and its shader right
 * below, the same size. Default plugs (which strip a cosmetic) show as nothing; an empty
 * shader is a faint bracket. A filled tile has the in-game item frame, drawn above the
 * art so the edge stays even. Shared by the Fashion tab's list and Choose outfit.
 */
export function OutfitTiles({
  outfit,
  manifest,
  size = "md",
}: {
  outfit: SavedLoadout;
  manifest: Manifest;
  size?: "sm" | "md";
}) {
  const fashion = useMemo(
    () => loadoutFashion(manifest, outfit.loadout.parameters.modsByBucket),
    [manifest, outfit.loadout.parameters.modsByBucket],
  );
  const exoticHash = outfit.loadout.parameters.exoticArmorHash;
  const exoticDef = exoticHash !== undefined ? manifest.def("DestinyInventoryItemDefinition", exoticHash) : undefined;
  const exoticSlot = exoticDef?.inventory?.bucketTypeHash !== undefined
    ? ARMOR_BUCKETS[exoticDef.inventory.bucketTypeHash as keyof typeof ARMOR_BUCKETS]
    : undefined;
  const tile = size === "sm" ? "size-8" : "size-10";
  const box = (filled: boolean) =>
    cn("relative flex shrink-0 items-center justify-center", tile, filled ? "bg-black/25" : "d2-brackets bg-black/15");
  const frame = (
    <span
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 z-10 border-white/24", size === "sm" ? "border" : "border-2")}
    />
  );
  return (
    // One column per slot: the ornament on top, its shader right below, the same size.
    <span className="grid grid-flow-col grid-rows-2 justify-start gap-1" aria-hidden>
      {ARMOR_SLOTS.flatMap((slot) => {
        const picks = fashion[slot];
        const shown = (hash: number | undefined) =>
          hash !== undefined && !isDefaultCosmetic(hash) ? fashionOptionFor(manifest, hash) : undefined;
        const ornament = shown(picks?.ornament);
        const shader = shown(picks?.shader);
        const exoticArt = slot === exoticSlot ? exoticDef?.displayProperties.icon : undefined;
        return [
          <span key={`${slot}-ornament`} title={SLOT_LABELS[slot]} className={box(!!(ornament || exoticArt))}>
            {ornament || exoticArt ? (
              <>
                <ItemIcon icon={ornament?.icon ?? exoticArt} size={40} className="size-full" />
                {frame}
              </>
            ) : (
              <ArmorSlotGlyph
                slot={slot}
                classType={outfit.loadout.classType}
                className={cn("text-muted-foreground", size === "sm" ? "size-4" : "size-5", "opacity-50")}
              />
            )}
          </span>,
          <span key={`${slot}-shader`} title={`${SLOT_LABELS[slot]} shader`} className={box(!!shader)}>
            {shader && (
              <>
                <ItemIcon icon={shader.icon} size={40} className="size-full" />
                {frame}
              </>
            )}
          </span>,
        ];
      })}
    </span>
  );
}
