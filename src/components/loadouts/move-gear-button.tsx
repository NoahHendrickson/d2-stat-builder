"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDataTransferHorizontalIcon, Loading03Icon } from "@hugeicons/core-free-icons";
import { CLASS_NAMES } from "@/lib/armory/stats";
import { useGearMove, type GearMoveTarget } from "@/lib/loadouts/gear-job";
import { Button } from "@/components/ui/button";
import { TooltipLabel } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Moves a set's or an in-game loadout's gear to its character (see gear-move.ts). While
 * items are moving it's a Stop button, for a move whose progress card was dismissed.
 */
export function MoveGearButton({
  target,
  classType,
  size,
  className,
  disabled,
  onClick,
}: {
  target: GearMoveTarget;
  classType: number;
  size?: "xs";
  className: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const move = useGearMove(target);
  if (move?.stop) {
    return (
      <Button variant="outline" size={size} className={className} onClick={move.stop} disabled={move.stopping}>
        <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
        Stop moving gear
      </Button>
    );
  }
  return (
    <TooltipLabel label="Keeps your current outfit. If another character has a weapon equipped, they’ll equip a non-exotic spare to send it over.">
      <Button size={size} className={className} onClick={onClick} disabled={disabled}>
        <HugeiconsIcon
          icon={move ? Loading03Icon : ArrowDataTransferHorizontalIcon}
          className={cn(move && "animate-spin")}
          aria-hidden
        />
        Move gear to {CLASS_NAMES[classType] ?? "character"}
      </Button>
    </TooltipLabel>
  );
}
