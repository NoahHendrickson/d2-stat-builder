"use client";

import { useState, type ComponentProps } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { DragDropIcon } from "@hugeicons/core-free-icons";
import { InGameSlotGrid } from "@/components/loadouts/ingame-slot-grid";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

/** Moves a slot's loadout without dragging: for the keyboard and touch. */
export function MoveSlotPopover({
  grid,
  from,
  disabled,
  onMove,
}: {
  /** The set's slots, as its own grid shows them. */
  grid: Omit<ComponentProps<typeof InGameSlotGrid>, "onSelect">;
  from: number;
  disabled: boolean;
  onMove: (from: number, to: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            className="h-8 gap-1.5 px-3"
            size="xs"
            aria-label={`Move slot ${from + 1} to another slot`}
            disabled={disabled}
          />
        }
      >
        <HugeiconsIcon icon={DragDropIcon} aria-hidden />
        Move
      </PopoverTrigger>
      <PopoverContent align="end" className="d2-frost w-72 gap-2 p-3">
        <PopoverTitle>Move to slot</PopoverTitle>
        <InGameSlotGrid
          {...grid}
          label="Move to slot"
          outsideHint="Not in this set yet"
          onSelect={(to) => {
            setOpen(false);
            if (to !== from) onMove(from, to);
          }}
        />
        <PopoverDescription className="text-xs">
          If the set already has a loadout there, the two swap.
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
