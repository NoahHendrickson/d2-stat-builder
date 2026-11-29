"use client";

import { useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { PaintBrush02Icon } from "@hugeicons/core-free-icons";
import type { Manifest } from "@/lib/manifest/load";
import { ARMOR_SLOTS } from "@/lib/armory/stats";
import { COSMETIC_KINDS } from "@/lib/armory/cosmetics";
import { loadoutFashion } from "@/lib/loadouts/fashion";
import { fashionOptionFor } from "@/lib/loadouts/fashion-options";
import type { SavedLoadout } from "@/lib/loadouts/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LOADOUT_SLOT_CLASS } from "@/components/loadouts/loadout-weapons-editor";
import { ItemIcon } from "@/components/loadouts/item-icon";

/** An outfit's ornaments and shaders, slot by slot, as small icons. */
export function OutfitIcons({ outfit, manifest }: { outfit: SavedLoadout; manifest: Manifest }) {
  const fashion = useMemo(
    () => loadoutFashion(manifest, outfit.loadout.parameters.modsByBucket),
    [manifest, outfit.loadout.parameters.modsByBucket],
  );
  return (
    <span className="flex flex-wrap gap-1" aria-hidden>
      {ARMOR_SLOTS.flatMap((slot) =>
        COSMETIC_KINDS.flatMap((kind) => {
          const hash = fashion[slot]?.[kind];
          if (hash === undefined) return [];
          return [<ItemIcon key={`${slot}-${kind}`} icon={fashionOptionFor(manifest, hash)?.icon} size={24} />];
        }),
      )}
    </span>
  );
}

/**
 * The editor's Choose outfit slot: the Fashion tab's outfits for the loadout's class, plus
 * shader-only outfits for any class. Picking one copies its picks into the loadout (the
 * caller decides what fits); the loadout keeps no link to the outfit.
 */
export function ChooseOutfit({
  outfits,
  classType,
  exoticHash,
  manifest,
  onChoose,
}: {
  outfits: readonly SavedLoadout[];
  classType: number | undefined;
  /** The loadout's exotic: outfits built around it come first. */
  exoticHash?: number;
  manifest: Manifest;
  onChoose: (outfit: SavedLoadout) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => {
    // By name: a legacy and an Armor 3.0 copy of an exotic are the same exotic.
    const nameOf = (hash: number | undefined) =>
      hash === undefined ? undefined : manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name;
    const loadoutExotic = nameOf(exoticHash);
    const mine = (o: SavedLoadout) =>
      loadoutExotic !== undefined && nameOf(o.loadout.parameters.exoticArmorHash) === loadoutExotic;
    return outfits
      .filter((o) => o.loadout.classType === 3 || o.loadout.classType === classType)
      .sort((a, b) => Number(mine(b)) - Number(mine(a)) || a.loadout.name.localeCompare(b.loadout.name));
  }, [outfits, classType, exoticHash, manifest]);
  const exoticName = (hash: number | undefined) =>
    hash === undefined ? undefined : manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Choose outfit" className={LOADOUT_SLOT_CLASS}>
        <span className="d2-brackets text-muted-foreground flex size-12 shrink-0 items-center justify-center bg-foreground/6" aria-hidden>
          <HugeiconsIcon icon={PaintBrush02Icon} strokeWidth={1.5} className="size-5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="d2-label text-[10px] leading-4">Fashion</span>
          <span className="truncate text-sm leading-5">Choose outfit</span>
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="d2-frost w-80 max-w-[calc(100vw-2rem)] gap-2 p-2">
        {options.length === 0 ? (
          <p className="text-muted-foreground p-1 text-xs">
            No outfits for this class yet. Make one on the Fashion tab.
          </p>
        ) : (
          <div role="listbox" aria-label="Outfits" className="d2-scroll flex max-h-96 flex-col overflow-y-auto overscroll-contain">
            {options.map((outfit) => (
              <button
                key={outfit.id}
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => {
                  onChoose(outfit);
                  setOpen(false);
                }}
                className="hover:bg-foreground/6 focus-visible:bg-foreground/6 flex min-w-0 cursor-pointer flex-col gap-1 p-2 text-left outline-none"
              >
                <span className="truncate text-sm">{outfit.loadout.name}</span>
                {exoticName(outfit.loadout.parameters.exoticArmorHash) && (
                  <span className="text-exotic truncate text-xs">
                    {exoticName(outfit.loadout.parameters.exoticArmorHash)}
                  </span>
                )}
                <OutfitIcons outfit={outfit} manifest={manifest} />
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
