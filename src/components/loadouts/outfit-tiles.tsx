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
 * An outfit at a glance: one tile per armor slot showing its ornament (or the slot's glyph
 * when it has none, or the exotic's own art in the exotic's slot), with the shader as a chip
 * in the corner. Default plugs (which strip a cosmetic) show as nothing. A slot with
 * nothing stored is a faint bracket. Shared by the Fashion tab's list and Choose outfit.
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
  const chip = size === "sm" ? "size-3.5" : "size-4";
  return (
    <span className="flex gap-1" aria-hidden>
      {ARMOR_SLOTS.map((slot) => {
        const picks = fashion[slot];
        const shown = (hash: number | undefined) =>
          hash !== undefined && !isDefaultCosmetic(hash) ? fashionOptionFor(manifest, hash) : undefined;
        const ornament = shown(picks?.ornament);
        const shader = shown(picks?.shader);
        const exoticArt = slot === exoticSlot ? exoticDef?.displayProperties.icon : undefined;
        return (
          <span
            key={slot}
            title={SLOT_LABELS[slot]}
            className={cn(
              "relative flex shrink-0 items-center justify-center",
              tile,
              picks || exoticArt ? "bg-black/25" : "d2-brackets bg-black/15",
            )}
          >
            {ornament || exoticArt ? (
              <ItemIcon icon={ornament?.icon ?? exoticArt} size={40} className="size-full" />
            ) : (
              <ArmorSlotGlyph
                slot={slot}
                classType={outfit.loadout.classType}
                className={cn("text-muted-foreground", picks ? "size-5" : "size-4 opacity-40")}
              />
            )}
            {shader && (
              <span className={cn("ring-background absolute -right-1 -bottom-1 overflow-hidden ring-1", chip)}>
                <ItemIcon icon={shader.icon} size={24} className="size-full" />
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}
