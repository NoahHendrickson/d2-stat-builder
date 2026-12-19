"use client";

import { TooltipLabel } from "@/components/ui/tooltip";
import { memo, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Alert02Icon,
  ArrowDown01Icon,
  Copy01Icon,
  Delete02Icon,
  Download04Icon,
  FloppyDiskIcon,
  LinkSquare02Icon,
  Loading03Icon,
  MoreVerticalIcon,
  PencilEdit02Icon,
  Share08Icon,
  SlidersHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { toast } from "@/lib/toast";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { LoadoutWeapon } from "@/lib/armory/weapons";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import type { Manifest } from "@/lib/manifest/load";
import { CLASS_NAMES, type StatIconMap } from "@/lib/armory/stats";
import { lastPlayedCharacter } from "@/lib/bungie/equip-client";
import { buildDimLoadoutUrl } from "@/lib/dim/loadout-link";
import { applySavedLoadout } from "@/lib/loadouts/apply-client";
import { runGearJob } from "@/lib/loadouts/gear-job";
import { saveLoadoutInGame, type InGameSlotChoice } from "@/lib/loadouts/ingame-save";
import { formatRelativeTime } from "@/lib/armor-table/relative-time";
import { resolveLoadout } from "@/lib/loadouts/resolve";
import { loadoutHashtags, type SavedLoadout } from "@/lib/loadouts/types";
import { LoadoutTagAssignSubmenu } from "@/components/loadouts/loadout-tag-menu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  LoadoutRowDetails,
  loadoutSetBonuses,
  SetBonusChip,
} from "@/components/loadouts/loadout-row-details";
import { LoadoutCardBody } from "@/components/loadouts/loadout-card-body";
import { LoadoutStatLine } from "@/components/loadouts/loadout-stat-line";
import { InGameSaveDialog } from "@/components/loadouts/ingame-save-dialog";

/**
 * One saved loadout as a large card on the loadouts page: name, set bonuses, the stat
 * line (which toggles the stat breakdown), Equip and the actions menu across the top,
 * then the body laid out like the editor drawer (see LoadoutCardBody).
 *
 * Memoized: the list renders (virtualized) rows with stable, loadout-taking callbacks,
 * so a keystroke in the search box or one row's expansion doesn't re-render every other
 * row. Expansion lives in the list so it survives the row scrolling out of the window.
 */
export const LoadoutRow = memo(function LoadoutRow({
  saved,
  open,
  onToggle,
  pieceMap,
  weaponMap,
  weapons,
  fashionUnlocks,
  provisional = false,
  incomplete = false,
  busyLabel,
  manifest,
  characters,
  statIcons,
  balancedTuningIcon,
  now,
  onEdit,
  onDuplicate,
  onDelete,
  onShare,
  onOptimize,
  onArmoryChanged,
  allTags,
  onSetTag,
  selected,
  onSelect,
}: {
  saved: SavedLoadout;
  open: boolean;
  onToggle: (id: string) => void;
  pieceMap: ReadonlyMap<string, ArmorPiece>;
  weaponMap: ReadonlyMap<string, LoadoutWeapon>;
  /** Every owned weapon, for making room and swapping an equipped exotic on equip. */
  weapons?: readonly LoadoutWeapon[];
  /** Unlocked ornaments and shaders, so Equip skips fashion that can't go in. */
  fashionUnlocks?: ReadonlySet<number>;
  /** The pieces are last visit's copy; Equip waits for the live profile. */
  provisional?: boolean;
  /** Bungie left out an inventory: armor that looks missing may not be, so Equip needs it all. */
  incomplete?: boolean;
  /** What's already equipping or moving gear, as a tooltip (useGearBlocked). */
  busyLabel?: string;
  manifest: Manifest;
  characters: ArmoryCharacter[];
  statIcons: StatIconMap;
  balancedTuningIcon?: string;
  /** Reference time for "edited … ago" (captured once by the list). */
  now: number;
  onEdit: (saved: SavedLoadout) => void;
  onDuplicate: (saved: SavedLoadout) => void;
  onDelete: (saved: SavedLoadout) => void;
  onShare: (saved: SavedLoadout) => void;
  /** Load the loadout's targets into the optimizer to look for better builds. */
  onOptimize: (saved: SavedLoadout) => void;
  onArmoryChanged: () => void;
  /** Every hashtag across the library, for the Tag submenu. */
  allTags: readonly string[];
  onSetTag: (saved: SavedLoadout, tag: string, present: boolean) => void;
  /** Set while the list is in select mode: whether this card is picked for bulk delete. */
  selected?: boolean;
  onSelect?: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [applying, setApplying] = useState(false);
  const [inGameSaveOpen, setInGameSaveOpen] = useState(false);
  const { loadout, optimizer } = saved;

  const resolved = useMemo(
    () => resolveLoadout(loadout, pieceMap, manifest, weaponMap),
    [loadout, pieceMap, manifest, weaponMap],
  );

  const className =
    loadout.classType === 3 ? "Any class" : CLASS_NAMES[loadout.classType];
  const targetCharacter = lastPlayedCharacter(
    characters,
    loadout.classType === 3
      ? resolved.armor.find((a) => a.piece)?.piece?.classType
      : loadout.classType,
  );
  const blockedLabel = provisional ? "Refreshing your gear from Bungie…" : busyLabel;
  const equippable = incomplete ? resolved.actionable : resolved.equippable;
  const canApply = equippable && !!targetCharacter && !blockedLabel;
  // An in-game slot would keep whatever is worn in a missing item's place, so it needs them all.
  const canSaveInGame = canApply && resolved.actionable && !resolved.missing;

  /** Equip the loadout; with a slot `choice`, also save it into that in-game slot. */
  const applyLoadout = async (choice?: InGameSlotChoice) => {
    if (!(choice ? canSaveInGame : canApply) || !targetCharacter) return;
    setApplying(true);
    try {
      const request = {
        saved,
        resolved,
        character: targetCharacter,
        armory: pieceMap.values(),
        weapons,
        fashionUnlocks,
        manifest,
        queryClient,
      };
      const outcome = await runGearJob({ kind: "equip", savingSlot: !!choice }, () =>
        choice ? saveLoadoutInGame({ ...request, choice }) : applySavedLoadout(request),
      );
      if (outcome) onArmoryChanged();
    } catch {
      toast.error("Apply failed — check your connection and try again");
    } finally {
      setApplying(false);
    }
  };

  const copyItemIds = async () => {
    if (!resolved.actionable) return;
    const query = [...resolved.armor, ...resolved.weapons]
      .map((a) => `id:'${a.ref.id}'`)
      .join(" OR ");
    try {
      await navigator.clipboard.writeText(query);
      toast.success("Item IDs copied — paste into DIM search");
    } catch {
      toast.error("Couldn't copy to clipboard");
    }
  };

  const openInDim = () => {
    window.open(buildDimLoadoutUrl(loadout), "_blank", "noopener,noreferrer");
  };

  const setBonuses = useMemo(
    () => loadoutSetBonuses(saved, manifest),
    [saved, manifest],
  );
  const meta = `${className}${resolved.subclass?.subclass ? ` · ${resolved.subclass.subclass}` : ""} · edited ${formatRelativeTime(saved.updatedAt, now)}`;

  return (
    <article
      aria-label={loadout.name}
      className="@container d2-card-frame flex flex-col gap-4 p-4 transition-[--line-alpha] duration-200 hover:[--line-alpha:1.6]"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {selected !== undefined && onSelect && (
          <Checkbox
            size="lg"
            className="d2-fade"
            checked={selected}
            onCheckedChange={() => onSelect(saved.id)}
            aria-label={`Select ${loadout.name}`}
          />
        )}
        <div className="flex min-w-0 flex-1 basis-48 flex-col">
          <h3 className="flex min-w-0 items-center gap-1.5 text-base leading-6 font-medium">
            <span className="truncate">{loadout.name}</span>
            {resolved.missing && (
              <TooltipLabel
                label={
                  equippable
                    ? "Some items aren't in your inventory. Equip leaves them out, but Save in-game needs them all."
                    : "Some items aren't in your inventory"
                }
              >
                <HugeiconsIcon icon={Alert02Icon}
                  strokeWidth={2}
                  tabIndex={0}
                  className="size-4 shrink-0 text-warning"
                  aria-label="Missing items"
                />
              </TooltipLabel>
            )}
          </h3>
          <p className="text-muted-foreground truncate text-xs leading-4">{meta}</p>
        </div>

        <SetBonusChip bonuses={setBonuses} />

        <button
          type="button"
          onClick={() => onToggle(saved.id)}
          aria-expanded={open}
          aria-label={open ? "Hide stat breakdown" : "Show stat breakdown"}
          // Phones: spread across the card's full width so all seven numbers fit on one line.
          className="text-foreground hover:bg-foreground/6 d2-hover-ring flex h-9 items-center gap-4 rounded-none normal:rounded-[8px] px-2 text-sm leading-5 tabular-nums outline-none transition-[background-color,outline-offset] focus-visible:ring-1 focus-visible:ring-outline-strong max-md:w-full max-md:justify-between max-md:gap-1 max-md:px-1"
        >
          {optimizer ? (
            <LoadoutStatLine optimizer={optimizer} statIcons={statIcons} />
          ) : (
            <span className="text-muted-foreground">Details</span>
          )}
          <HugeiconsIcon icon={ArrowDown01Icon}
            strokeWidth={2}
            className={cn(
              "text-muted-foreground size-3 transition-transform",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <TooltipLabel
            label={blockedLabel}
            disabled={!blockedLabel}
          >
            <Button
              variant="emphatic"
              size="xs"
              className="h-8 gap-1.5 px-4"
              onClick={() => applyLoadout()}
              disabled={!canApply}
            >
              {applying && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
              Equip
            </Button>
          </TooltipLabel>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="icon" variant="dashed" />}
              aria-label={`Actions for ${loadout.name}`}
            >
              <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} className="size-4" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-50">
              <DropdownMenuItem onClick={() => onOptimize(saved)}>
                <HugeiconsIcon icon={SlidersHorizontalIcon} aria-hidden />
                Optimize
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => applyLoadout()} disabled={!canApply}>
                <HugeiconsIcon icon={Download04Icon} aria-hidden />
                Equip
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setInGameSaveOpen(true)} disabled={!canSaveInGame}>
                <HugeiconsIcon icon={FloppyDiskIcon} aria-hidden />
                Save in-game
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onEdit(saved)}>
                <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden />
                Edit
              </DropdownMenuItem>
              <LoadoutTagAssignSubmenu
                assigned={loadoutHashtags(loadout)}
                tags={allTags}
                onToggle={(tag, checked) => onSetTag(saved, tag, checked)}
                onCreate={(tag) => onSetTag(saved, tag, true)}
              />
              <DropdownMenuItem onClick={() => onShare(saved)}>
                <HugeiconsIcon icon={Share08Icon} aria-hidden />
                Share
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onDuplicate(saved)}>
                <HugeiconsIcon icon={Copy01Icon} aria-hidden />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem onClick={copyItemIds} disabled={!resolved.actionable}>
                <HugeiconsIcon icon={Copy01Icon} aria-hidden />
                Copy item IDs
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openInDim}>
                <HugeiconsIcon icon={LinkSquare02Icon} aria-hidden />
                Open in DIM
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => onDelete(saved)}>
                <HugeiconsIcon icon={Delete02Icon} aria-hidden />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {loadout.notes && (
        <p className="text-muted-foreground -mt-2 line-clamp-2 text-sm whitespace-pre-wrap">
          {loadout.notes}
        </p>
      )}

      <LoadoutCardBody saved={saved} resolved={resolved} manifest={manifest} />

      {inGameSaveOpen && targetCharacter && (
        <InGameSaveDialog
          open
          onOpenChange={setInGameSaveOpen}
          loadoutName={loadout.name}
          character={targetCharacter}
          manifest={manifest}
          onConfirm={(choice) => void applyLoadout(choice)}
        />
      )}

      {open && (
        <LoadoutRowDetails
          saved={saved}
          resolved={resolved}
          manifest={manifest}
          characters={characters}
          statIcons={statIcons}
          balancedTuningIcon={balancedTuningIcon}
        />
      )}
    </article>
  );
});
