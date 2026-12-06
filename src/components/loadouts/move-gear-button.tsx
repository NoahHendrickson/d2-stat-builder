"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDataTransferHorizontalIcon, Loading03Icon } from "@hugeicons/core-free-icons";
import { CLASS_NAMES } from "@/lib/armory/stats";
import { Button } from "@/components/ui/button";
import { TooltipLabel } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Moves a set's or an in-game loadout's gear to its character (see gear-move.ts). */
export function MoveGearButton({
  classType,
  moving,
  size,
  className,
  disabled,
  onClick,
}: {
  classType: number;
  moving: boolean;
  size?: "xs";
  className: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <TooltipLabel label="Moves every weapon and armor piece without equipping them">
      <Button size={size} className={className} onClick={onClick} disabled={disabled}>
        <HugeiconsIcon
          icon={moving ? Loading03Icon : ArrowDataTransferHorizontalIcon}
          className={cn(moving && "animate-spin")}
          aria-hidden
        />
        Move gear to {CLASS_NAMES[classType] ?? "character"}
      </Button>
    </TooltipLabel>
  );
}
