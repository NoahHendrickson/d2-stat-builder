"use client";

import { TooltipLabel } from "@/components/ui/tooltip";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Delete02Icon,
  Loading03Icon,
  MoreVerticalIcon,
} from "@hugeicons/core-free-icons";
import { toast } from "@/lib/toast";
import { setTag, type ItemTag } from "@/lib/inventory/annotations";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import { peekArmory } from "@/lib/armory/use-armory";
import { CLASS_NAMES } from "@/lib/armory/stats";
import { planSpares } from "@/lib/bungie/equip-plan";
import {
  equipItemRef,
  lastPlayedCharacter,
  postEquipRequest,
  vaultedNote,
} from "@/lib/bungie/equip-client";
import { runGearJob, useGearBlocked } from "@/lib/loadouts/gear-job";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { FavoriteHeart } from "@/components/favorite-heart";

type Action = "move" | "equip";

/**
 * The tag toggles, in the phone menu and the row's buttons alike. An active toggle stays
 * visible when the row isn't hovered; Junk's fills in, Favorite's heart does.
 */
const ROW_TAGS: readonly {
  tag: ItemTag;
  name: string;
  /** What clicking does while the piece has / hasn't the tag. */
  on: string;
  off: string;
  activeVariant: "default" | "outline";
  glyph: (active: boolean, className: string) => ReactNode;
}[] = [
  {
    tag: "favorite",
    name: "Favorite",
    on: "Remove from favorites",
    off: "Favorite",
    activeVariant: "outline",
    glyph: (active, className) => <FavoriteHeart filled={active} className={className} />,
  },
  {
    tag: "junk",
    name: "Junk",
    on: "Unmark junk",
    off: "Mark as junk",
    activeVariant: "default",
    glyph: (_, className) => <HugeiconsIcon icon={Delete02Icon} className={className} aria-hidden />,
  },
];

/**
 * Takes no room until its row is hovered or holds keyboard focus (sr-only keeps it tabbable;
 * focus-visible, so a clicked button doesn't pin the actions open after the mouse leaves), so
 * piece names get the whole name cell otherwise. Always shown on touch screens.
 */
const REVEAL_ON_ROW_HOVER =
  "sr-only group-hover/row:not-sr-only group-has-[:focus-visible]/row:not-sr-only pointer-coarse:not-sr-only";

function moveDisabledReason(
  piece: ArmorPiece,
  target: ArmoryCharacter | undefined,
): string | null {
  if (!target)
    return `No ${CLASS_NAMES[piece.classType] ?? "matching"} character`;
  if (piece.location === "equipped")
    return "Equipped items can't be moved — equip something else first";
  if (piece.location === "inventory" && piece.characterId === target.id)
    return "Already on that character";
  return null;
}

function equipDisabledReason(
  piece: ArmorPiece,
  target: ArmoryCharacter | undefined,
): string | null {
  if (!target)
    return `No ${CLASS_NAMES[piece.classType] ?? "matching"} character`;
  if (piece.location === "equipped") {
    return piece.characterId === target.id
      ? "Already equipped"
      : "Equipped on another character — equip something else on them first";
  }
  return null;
}

interface ArmorRowActionsProps {
  piece: ArmorPiece;
  characters: ArmoryCharacter[];
  onDone: () => void;
  /** The table shows last visit's gear; nothing may be moved until the live profile lands. */
  provisional?: boolean;
  /** Its Manager tag; Favorite or Junk replaces any other tag, and clicking it again clears it. */
  tag?: ItemTag;
}

/**
 * Move / Equip a single piece onto its class's most recently played character,
 * via the same /api/bungie/equip proxy the builder's "Equip items" uses
 * (mode: "move" skips the equip step), and Favorite / Junk toggles on the Manager's tag
 * store. Shared by the phone menu and the desktop buttons.
 */
function useArmorRowActions({ piece, characters, onDone, provisional = false, tag }: ArmorRowActionsProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Action | null>(null);
  // Every owned piece, read at click time. Subscribing via useArmory() here would give
  // each virtualized row its own set of query observers just to plan spares.
  const ownedPieces = (): ArmorPiece[] => peekArmory(queryClient)?.pieces ?? [];

  const target = lastPlayedCharacter(characters, piece.classType);
  const toggleTag = (t: ItemTag) => setTag([piece.instanceId], tag === t ? undefined : t);
  const refreshing = provisional ? "Refreshing your gear from Bungie…" : null;
  const busyLabel = useGearBlocked("piece") ?? null;
  const reasons: Record<Action, string | null> = {
    move: refreshing ?? moveDisabledReason(piece, target) ?? busyLabel,
    equip: refreshing ?? equipDisabledReason(piece, target) ?? busyLabel,
  };

  const run = (action: Action) => runGearJob({ kind: "piece" }, () => send(action));
  const send = async (action: Action) => {
    if (!target || busy) return;
    setBusy(action);
    const className = CLASS_NAMES[piece.classType] ?? "character";
    const pending = toast.loading(
      `${action === "move" ? "Moving" : "Equipping"} ${piece.name}`,
      `${action === "move" ? "to" : "on"} your ${className}`,
    );
    try {
      const items = [equipItemRef(piece)];
      const owned = ownedPieces();
      const results = await postEquipRequest(
        {
          characterId: target.id,
          mode: action,
          items,
          spares: planSpares(owned, items, target.id),
        },
        {
          queryClient,
          failureMessage: `${action === "move" ? "Move" : "Equip"} failed`,
          notify: pending,
        },
      );
      if (!results) return;

      const result = results[0];
      if (result?.ok) {
        const nameOf = (id: string) =>
          owned.find((p) => p.instanceId === id)?.name ?? "a piece";
        pending.success(
          action === "move"
            ? `Moved ${piece.name} to your ${className}`
            : `Equipped ${piece.name} on your ${className}`,
          result.vaulted?.length ? vaultedNote(result.vaulted, nameOf) : undefined,
        );
        onDone();
      } else {
        pending.error(`${piece.name}: ${result?.message ?? "action failed"}`);
      }
    } catch {
      pending.error("Request failed — check your connection and try again");
    } finally {
      setBusy(null);
    }
  };

  return { busy, target, reasons, run, toggleTag };
}

/**
 * Phones: one menu in place of three always-on buttons, so the name cell can be narrow
 * enough to leave the stats in view.
 */
export function ArmorRowMenu(props: ArmorRowActionsProps) {
  const { piece, tag } = props;
  const { busy, target, reasons, run, toggleTag } = useArmorRowActions(props);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${piece.name} actions`}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("shrink-0", tag === "junk" && "text-destructive")}
          />
        }
      >
        {busy ? (
          <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
        ) : (
          <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} aria-hidden />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {(["move", "equip"] as const).map((action) => (
          <DropdownMenuItem
            key={action}
            disabled={Boolean(reasons[action]) || busy !== null}
            onClick={() => void run(action)}
            className="h-auto flex-col items-start gap-0 py-1.5"
          >
            {action === "move" ? "Move" : "Equip"}
            {target && !reasons[action] && (
              <span className="text-muted-foreground text-xs">
                {action === "move" ? "To" : "On"} your {CLASS_NAMES[piece.classType] ?? "character"}
              </span>
            )}
            {reasons[action] && (
              <span className="text-muted-foreground text-xs">{reasons[action]}</span>
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {ROW_TAGS.map((t) => (
          <DropdownMenuItem key={t.tag} onClick={() => toggleTag(t.tag)}>
            {t.glyph(tag === t.tag, "size-4")}
            {tag === t.tag ? t.on : t.off}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Wider screens: Move and Equip, then the tag toggles. Takes no room until its row
 * (`group/row`) is hovered or focused; the heart stays visible on favorites and the bin
 * on junk pieces.
 */
export function ArmorRowButtons(props: ArmorRowActionsProps) {
  const { tag } = props;
  const { busy, reasons, run, toggleTag } = useArmorRowActions(props);
  return (
    <div className="flex shrink-0 items-center gap-1">
      <div className={cn("flex items-center gap-1", !busy && REVEAL_ON_ROW_HOVER)}>
        {(["move", "equip"] as const).map((action) => (
          <TooltipLabel
            label={reasons[action] ?? undefined}
            key={action}
            disabled={Boolean(reasons[action])}
          >
            <Button
              size="sm"
              variant="outline"
              className="h-6 px-2 text-xs"
              disabled={Boolean(reasons[action]) || busy !== null}
              onClick={() => void run(action)}
            >
              {busy === action && (
                <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
              )}
              {action === "move" ? "Move" : "Equip"}
            </Button>
          </TooltipLabel>
        ))}
      </div>
      {ROW_TAGS.map((t) => {
        const active = tag === t.tag;
        return (
          <span key={t.tag} className={cn("flex", !active && REVEAL_ON_ROW_HOVER)}>
            <TooltipLabel label={active ? t.on : t.off}>
              <Button
                size="sm"
                variant={active ? t.activeVariant : "outline"}
                className={cn("size-6 p-0", !active && "text-muted-foreground")}
                aria-label={t.name}
                aria-pressed={active}
                onClick={() => toggleTag(t.tag)}
              >
                {t.glyph(active, "size-3")}
              </Button>
            </TooltipLabel>
          </span>
        );
      })}
    </div>
  );
}
