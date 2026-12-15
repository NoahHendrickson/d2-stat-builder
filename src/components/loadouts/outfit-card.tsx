"use client";

import { memo, useMemo, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Copy01Icon,
  Delete02Icon,
  Loading03Icon,
  MoreVerticalIcon,
  Share08Icon,
  TShirtIcon,
} from "@hugeicons/core-free-icons";
import type { Armory } from "@/lib/armory/fetch";
import { ARMOR_SLOTS, CLASS_NAMES, SLOT_LABELS, type ArmorSlot } from "@/lib/armory/stats";
import { COSMETIC_KINDS } from "@/lib/armory/cosmetics";
import type { Manifest } from "@/lib/manifest/load";
import { loadoutFashion, withSlotFashion } from "@/lib/loadouts/fashion";
import { fashionOptionsForSlot } from "@/lib/loadouts/fashion-options";
import { outfitData, outfitSlotPieces, type OutfitDraft, type OutfitExotic } from "@/lib/loadouts/outfits";
import { isCreating } from "@/lib/loadouts/use-loadouts";
import type { SavedLoadout, SavedLoadoutData } from "@/lib/loadouts/types";
import { ANY_CLASS } from "@/lib/inventory/buckets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OutfitExoticPicker } from "@/components/loadouts/outfit-exotic-picker";
import { ArmorSlotGlyph } from "@/components/loadouts/armor-slot-glyph";
import { FashionCell } from "@/components/loadouts/piece-fashion";
import { ArmorThumb } from "@/components/armor-thumb";

/** The shader picker's "Apply to all slots", shared by every card. */
export interface ShaderToAll {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/**
 * One outfit on the Fashion tab, edited in place: the exotic it's built around and its name
 * across the top, then a column per armor slot (ornament over shader), each a cell that
 * opens its picker. `onChange` gets every edit; the caller saves it (a saved outfit at
 * once, a new one on Save). `actions` is the row along the bottom, `menu` the items of its
 * ⋮ menu.
 */
export function OutfitCard({
  draft,
  onChange,
  exotic,
  exotics,
  armory,
  manifest,
  shaderToAll,
  actions,
  menu,
  note,
  creating,
}: {
  creating?: boolean;
  draft: OutfitDraft;
  onChange: (next: OutfitDraft) => void;
  /** The exotic it's built around, resolved for display. */
  exotic: OutfitExotic | undefined;
  exotics: readonly OutfitExotic[];
  armory: Armory;
  manifest: Manifest;
  shaderToAll: ShaderToAll;
  actions: ReactNode;
  menu: ReactNode;
  /** A line under the cells (e.g. that it isn't saved yet). */
  note?: ReactNode;
}) {
  const { classType } = draft;
  const fashion = useMemo(() => loadoutFashion(manifest, draft.modsByBucket), [manifest, draft.modsByBucket]);
  const name = draft.name.trim() || "Outfit";
  const target = (slot: ArmorSlot) => `${CLASS_NAMES[classType] ?? "Any class"} ${SLOT_LABELS[slot]}`;

  const setExotic = (picked: OutfitExotic | null) => {
    const next: OutfitDraft = { ...draft };
    if (picked) next.exoticHash = picked.itemHash;
    else delete next.exoticHash;
    onChange(next);
  };
  const setAllShaders = (hash: number | undefined) => {
    let modsByBucket = draft.modsByBucket;
    for (const slot of ARMOR_SLOTS) {
      modsByBucket = withSlotFashion(modsByBucket, slot, { ...fashion[slot], shader: hash });
    }
    onChange({ ...draft, modsByBucket });
  };
  const rename = (value: string) => {
    if (value.trim() && value.trim() !== draft.name.trim()) onChange({ ...draft, name: value.trim() });
  };

  return (
    <div inert={creating} role="group" aria-label={name} className="d2-card-frame flex min-w-0 flex-col gap-2 p-1.5">
      <div className="flex min-w-0 items-center gap-1 pt-1 pr-1 pl-1">
        {classType !== ANY_CLASS && (
          <OutfitExoticPicker
            exotics={exotics}
            classType={classType}
            current={draft.exoticHash}
            onPick={setExotic}
            trigger={
              <button
                type="button"
                aria-label={exotic ? `Built around ${exotic.name}. Change exotic` : "Choose an exotic"}
                className="d2-hover-ring hover:bg-foreground/6 data-[popup-open]:bg-foreground/6 flex shrink-0 cursor-pointer p-0.5 outline-none transition-[background-color,outline-offset] focus-visible:ring-1 focus-visible:ring-outline-strong"
              >
                {exotic ? (
                  <ArmorThumb icon={exotic.icon} alt={exotic.name} size={32} />
                ) : (
                  <span className="d2-brackets text-muted-foreground flex size-8 items-center justify-center bg-black/20">
                    <ArmorSlotGlyph slot="helmet" classType={classType} className="size-4 opacity-60" />
                  </span>
                )}
              </button>
            }
          />
        )}
        {/* The name, edited in place; it's kept when the field loses focus. */}
        <Input
          key={draft.name}
          aria-label="Outfit name"
          defaultValue={draft.name}
          maxLength={60}
          onBlur={(e) => rename(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = draft.name;
              e.currentTarget.blur();
            }
          }}
          className="hover:border-foreground/25 h-8 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-sm dark:bg-transparent"
        />
      </div>

      {/* A column per slot: the ornament on top, its shader right below. */}
      <div className="grid grid-flow-col grid-rows-2 justify-start gap-1 px-1.5">
        {ARMOR_SLOTS.flatMap((slot) =>
          COSMETIC_KINDS.map((kind) => {
            // An any-class outfit is shaders only (an imported ornament still shows, to remove).
            if (kind === "ornament" && classType === ANY_CLASS && fashion[slot]?.ornament === undefined) {
              return <span key={`${slot}-${kind}`} className="size-10" aria-hidden />;
            }
            return (
              <FashionCell
                key={`${slot}-${kind}`}
                kind={kind}
                targetName={target(slot)}
                getOptions={() =>
                  fashionOptionsForSlot(
                    manifest,
                    outfitSlotPieces(armory.pieces, slot, exotic),
                    classType,
                    slot,
                    armory.fashionUnlocks,
                  )
                }
                manifest={manifest}
                unlocks={armory.fashionUnlocks}
                pick={fashion[slot]?.[kind]}
                worn={undefined}
                onPick={(hash) =>
                  onChange({
                    ...draft,
                    modsByBucket: withSlotFashion(draft.modsByBucket, slot, { ...fashion[slot], [kind]: hash }),
                  })
                }
                pickAll={kind === "shader" ? { ...shaderToAll, onPick: setAllShaders } : undefined}
              />
            );
          }),
        )}
      </div>
      {note && <p className="text-muted-foreground px-1.5 text-xs">{note}</p>}

      <div className="mt-auto flex gap-1.5 px-1.5 pt-1 pb-1.5">
        {actions}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon" variant="dashed" />} aria-label={`Actions for ${name}`}>
            <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} className="size-4" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/** Memoized saved-outfit card so edits to one outfit (or a new draft) don't re-render siblings. */
export const SavedOutfitCard = memo(function SavedOutfitCard({
  outfit,
  draft,
  exotic,
  exotics,
  armory,
  manifest,
  shaderToAll,
  hasCharacter,
  applying,
  blocked,
  onCommit,
  onCopyFromEquipped,
  onApply,
  onShare,
  onDuplicate,
  onDelete,
}: {
  outfit: SavedLoadout;
  draft: OutfitDraft;
  exotic: OutfitExotic | undefined;
  exotics: readonly OutfitExotic[];
  armory: Armory;
  manifest: Manifest;
  shaderToAll: ShaderToAll;
  hasCharacter: boolean;
  applying: boolean;
  blocked: string | undefined;
  onCommit: (id: string, next: OutfitDraft) => void;
  onCopyFromEquipped: (id: string, draft: OutfitDraft) => void;
  onApply: (data: SavedLoadoutData | null, id: string) => void;
  onShare: (data: SavedLoadoutData) => void;
  onDuplicate: (data: SavedLoadoutData) => void;
  onDelete: (outfit: SavedLoadout) => void;
}) {
  const data = outfitData(draft);
  return (
    <OutfitCard
      creating={isCreating(outfit)}
      draft={draft}
      onChange={(next) => onCommit(outfit.id, next)}
      exotic={exotic}
      exotics={exotics}
      armory={armory}
      manifest={manifest}
      shaderToAll={shaderToAll}
      actions={
        <Button
          variant="emphatic"
          className="flex-1"
          aria-label={`Apply ${outfit.loadout.name}`}
          onClick={() => onApply(data, outfit.id)}
          disabled={blocked !== undefined}
          title={blocked}
        >
          {applying && (
            <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
          )}
          Apply
        </Button>
      }
      menu={
        <>
          <DropdownMenuItem
            onClick={() => onCopyFromEquipped(outfit.id, draft)}
            disabled={!hasCharacter}
          >
            <HugeiconsIcon icon={TShirtIcon} aria-hidden />
            Copy from equipped
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => data && onShare(data)}>
            <HugeiconsIcon icon={Share08Icon} aria-hidden />
            Share
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => data && onDuplicate(data)}>
            <HugeiconsIcon icon={Copy01Icon} aria-hidden />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(outfit)}>
            <HugeiconsIcon icon={Delete02Icon} aria-hidden />
            Delete
          </DropdownMenuItem>
        </>
      }
    />
  );
});
