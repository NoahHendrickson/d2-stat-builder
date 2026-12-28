"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, MinusSignIcon, UnavailableIcon } from "@hugeicons/core-free-icons";
import {
  slotAppearanceInSet,
  type InGameLoadoutIdentifiers,
  type InGameLoadoutSlot,
  type SlotIdentifiers,
} from "@/lib/bungie/ingame-loadouts";
import { inGameImportName } from "@/lib/loadouts/ingame-import";
import { Emblem } from "@/components/loadouts/ingame-save-dialog";
import { useSlotDrag } from "@/components/loadouts/use-slot-drag";
import { TooltipLabel } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** What a slot is called on screen: the game's name for it, the same one an import uses. */
export const inGameSlotName = (slot: InGameLoadoutSlot, identifiers: InGameLoadoutIdentifiers) =>
  slot.empty ? "Empty" : inGameImportName(slot, identifiers.names);

/** What an activity set does with a slot. One it leaves alone has none. */
export type SetSlotState =
  | { kind: "loadout"; name: string }
  /** Its loadout has been deleted from Conflux. */
  | { kind: "deleted" }
  /** Applying the set deletes what the game holds there. */
  | { kind: "kept-empty" };

/** The words for a slot in a set: its tooltip, what a screen reader adds, and its corner button. */
function slotInSetCopy(state: SetSlotState | undefined, name: string, empty: boolean, outside: string) {
  switch (state?.kind) {
    case "loadout":
      return { tooltip: state.name, description: state.name, toggle: "Leave out of this set" };
    case "deleted":
      return { tooltip: "Deleted loadout", description: "a deleted loadout", toggle: "Leave out of this set" };
    case "kept-empty":
      return {
        tooltip: empty ? "Kept empty" : `Kept empty. Applying this set deletes ${name}`,
        description: "kept empty",
        toggle: "Leave this slot alone",
      };
    case undefined:
      return { tooltip: outside, description: "not assigned", toggle: "Add what's in this slot" };
  }
}

/**
 * A character's in-game slots as the game lays them out: numbered emblems four across,
 * five rows when every slot is unlocked. Names are on hover. Clicking one selects it. With
 * `assignments` the grid shows an activity set: slots it fills have an emblem and the rest
 * are empty placeholders, so it's plain what applying it won't touch. A slot whose loadout
 * has been deleted has a warning-coloured number, and one the set keeps empty has a
 * crossed-out circle. `peek` shows what the game holds
 * in the slots the set leaves alone, dimmed so they still read as outside the set. With
 * `onToggleSlot`, hovering a slot offers a minus to take it out of the set, or a plus to
 * put what the game holds there into it. With `onMoveSlot`, a slot in the set can be
 * dragged to another with the mouse; the number stays with the slot.
 */
export function InGameSlotGrid({
  label = "In-game slots",
  outsideHint = "Not in this set, so it won't change",
  slots,
  identifiers,
  selectedIndex,
  onSelect,
  assignments,
  labelsFor,
  peek = false,
  onToggleSlot,
  copyDisabled,
  onMoveSlot,
}: {
  label?: string;
  /** Tooltip for a slot the set leaves alone. */
  outsideHint?: string;
  slots: readonly InGameLoadoutSlot[];
  identifiers: InGameLoadoutIdentifiers;
  selectedIndex: number | undefined;
  onSelect: (index: number) => void;
  /** What the set does with each of its slots. Absent when showing the game's own slots. */
  assignments?: ReadonlyMap<number, SetSlotState>;
  /** The name, icon and colour the set chose for a slot, if any. */
  labelsFor?: (index: number) => SlotIdentifiers | undefined;
  peek?: boolean;
  copyDisabled?: (index: number) => boolean;
  /** Add or remove a slot; absent while the set can't be edited. */
  onToggleSlot?: (slot: InGameLoadoutSlot) => void;
  /** Move a slot's loadout to another slot; absent while the set can't be edited. */
  onMoveSlot?: (from: number, to: number) => void;
}) {
  const { drag, startPress, gridProps } = useSlotDrag(onMoveSlot);
  const draggedSlot = drag && slots.find((s) => s.index === drag.from);
  const dragged =
    draggedSlot && slotAppearanceInSet(draggedSlot, true, identifiers, labelsFor?.(drag.from));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("relative grid w-full grid-cols-4 gap-1.5", drag && "cursor-grabbing select-none")}
      {...gridProps}
    >
      {slots.map((slot) => {
        const checked = slot.index === selectedIndex;
        const name = inGameSlotName(slot, identifiers);
        const state = assignments?.get(slot.index);
        const keptEmpty = state?.kind === "kept-empty";
        const filled = !!state && !keptEmpty;
        const shown = assignments
          ? slotAppearanceInSet(slot, filled, identifiers, labelsFor?.(slot.index))
          : slot;
        const peeking = !!assignments && peek && !state && !slot.empty;
        const outside = peeking ? `${name} is in-game. ${outsideHint}` : outsideHint;
        const copy = assignments && slotInSetCopy(state, name, slot.empty, outside);
        // Nothing to add from a slot that's empty in the game; clicking it picks a loadout.
        const canToggle = !!onToggleSlot && (!!state || (!copyDisabled?.(slot.index) && !slot.empty));
        const dropTarget = drag?.over === slot.index;
        return (
          <div key={slot.index} data-slot-index={slot.index} className="group/tile relative min-w-0">
          <TooltipLabel label={copy?.tooltip ?? name}>
            <button
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`Slot ${slot.index + 1}, ${name}${copy ? `: ${copy.description}` : ""}`}
              onClick={() => onSelect(slot.index)}
              onPointerDown={filled ? (e) => startPress(e, slot.index) : undefined}
              className="group flex w-full min-w-0 cursor-pointer outline-none"
            >
              <span
                aria-hidden
                className={cn(
                  "d2-hover-ring relative flex aspect-square w-full items-center justify-center transition-shadow group-focus-visible:ring-1 group-focus-visible:ring-outline-strong",
                  shown.empty ? "d2-brackets bg-black/25" : "bg-foreground/6",
                  // While dragging, only the slot it would land in is marked.
                  (drag ? dropTarget : checked) && "d2-tile-selected",
                  drag?.from === slot.index && "opacity-40",
                )}
              >
                {!shown.empty && (
                  // Its own layer, so a drop can slide it in from another tile.
                  <span data-slot-emblem className="absolute inset-0">
                    <Emblem
                      identifiers={identifiers}
                      iconHash={shown.iconHash}
                      colorHash={shown.colorHash}
                      size={72}
                    />
                  </span>
                )}
                {keptEmpty && (
                  <HugeiconsIcon icon={UnavailableIcon} className="text-muted-foreground size-6" aria-hidden />
                )}
                {peeking && (
                  <>
                    <span data-slot-peek className="absolute inset-0 opacity-40">
                      <Emblem
                        identifiers={identifiers}
                        iconHash={slot.iconHash}
                        colorHash={slot.colorHash}
                        size={72}
                      />
                    </span>
                    {/* The emblem covers the tile's own brackets, so they're drawn again above it. */}
                    <span className="d2-brackets absolute inset-0" />
                  </>
                )}
                <span
                  className={cn(
                    "absolute bottom-1 left-1 z-20 flex h-4 min-w-4 items-center justify-center bg-black/50 px-1 text-[11px] leading-none font-medium tabular-nums backdrop-blur-sm",
                    state?.kind === "deleted" ? "text-warning" : "text-white",
                  )}
                >
                  {slot.index + 1}
                </span>
              </span>
            </button>
          </TooltipLabel>
          {canToggle && (
            <TooltipLabel label={copy?.toggle}>
              <button
                type="button"
                aria-label={`${state ? "Exclude" : "Include"} slot ${slot.index + 1}`}
                onClick={() => onToggleSlot(slot)}
                // Always showing on touch screens, which have no hover.
                className="focus-visible:ring-outline-strong absolute top-1 right-1 z-20 flex size-5 cursor-pointer items-center justify-center border border-white/24 bg-black/70 text-white opacity-0 outline-none transition-opacity group-hover/tile:opacity-100 hover:bg-black/90 focus-visible:opacity-100 focus-visible:ring-1 [@media(pointer:coarse)]:opacity-100"
              >
                <HugeiconsIcon icon={state ? MinusSignIcon : Add01Icon} strokeWidth={2} className="size-3" aria-hidden />
              </button>
            </TooltipLabel>
          )}
          </div>
        );
      })}
      {drag && dragged && (
        <span
          aria-hidden
          data-slot-dragged
          className="bg-foreground/6 pointer-events-none absolute z-30 overflow-hidden shadow-[0_8px_20px_rgb(0_0_0/0.4)]"
          style={{ left: drag.x, top: drag.y, width: drag.size, height: drag.size }}
        >
          <Emblem
            identifiers={identifiers}
            iconHash={dragged.iconHash}
            colorHash={dragged.colorHash}
            size={72}
          />
        </span>
      )}
    </div>
  );
}
