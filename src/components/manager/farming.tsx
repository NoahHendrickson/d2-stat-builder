"use client";

import { useEffect } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { PlantIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { useProfile } from "@/lib/armory/use-profile";
import { annotationsStore } from "@/lib/inventory/annotations";
import type { ManagerInventory } from "@/lib/inventory/build";
import { farmingPlans } from "@/lib/inventory/farming";
import { moveOps, recentlyMoved } from "@/lib/inventory/move-queue";
import { characterName } from "@/lib/inventory/moves";
import { createValueStore, useStoreSelector, useStoreValue } from "@/lib/value-store";
import { useManagerActions } from "./manager-context";

/** The character being farmed on, or null. Lasts for the session (not saved). */
export const farmingStore = createValueStore<string | null>(null);

export function useIsFarming(characterId: string): boolean {
  return useStoreSelector(farmingStore, (id) => id === characterId, false);
}

/**
 * Runs farming mode: after each profile refresh (the manager refetches every 30 seconds
 * while the tab is visible, see useInventory), sends the least wanted items to the vault
 * so every gear slot on the farmed character has room for a drop.
 */
export function FarmingRunner({ inventory }: { inventory: ManagerInventory }) {
  const characterId = useStoreValue(farmingStore);
  const actions = useManagerActions();
  // createInventoryView can reuse the same object across refreshes and move acknowledgements.
  // Wake the runner independently so a skipped pass resumes when moves finish.
  const { dataUpdatedAt } = useProfile().query;
  const moves = useStoreValue(moveOps);

  useEffect(() => {
    if (!characterId || !actions) return;
    if (!inventory.characters.some((c) => c.id === characterId)) {
      farmingStore.set(null);
      return;
    }
    // Check live state too: an earlier effect may already have queued a move.
    if (moveOps.get().some((o) => o.status === "pending")) return;
    const plans = farmingPlans(inventory, characterId, {
      annotations: annotationsStore.get(),
      recent: recentlyMoved(),
    });
    for (const steps of plans) void actions.runSteps(steps);
  }, [inventory, characterId, actions, moves, dataUpdatedAt]);

  return null;
}

export function FarmingBanner({ inventory }: { inventory: ManagerInventory }) {
  const characterId = useStoreValue(farmingStore);
  const character = inventory.characters.find((c) => c.id === characterId);
  if (!character) return null;
  return (
    <div
      role="status"
      className="bg-foreground/10 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
    >
      <HugeiconsIcon icon={PlantIcon} className="size-4 shrink-0" aria-hidden />
      <span className="font-medium">Farming on your {characterName(character)}</span>
      <span className="text-muted-foreground">
        Every 30 seconds, extras go to the vault so each gear slot keeps room for a drop.
      </span>
      <Button variant="default" size="sm" className="ml-auto" onClick={() => farmingStore.set(null)}>
        Stop
      </Button>
    </div>
  );
}
