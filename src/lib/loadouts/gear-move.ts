"use client";

import type { QueryClient } from "@tanstack/react-query";
import { createStore, useStore } from "@/lib/create-store";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { freshArmory } from "@/lib/armory/fresh-armory";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { vaultedNote } from "@/lib/bungie/equip-client";
import { annotationsStore } from "@/lib/inventory/annotations";
import { recentlyMoved, requestMoves } from "@/lib/inventory/move-queue";
import type { MoveStep } from "@/lib/inventory/smart-moves";
import { peekInventory } from "@/lib/inventory/use-inventory";
import { toast } from "@/lib/toast";
import {
  beginApplyProgress,
  finishApplyProgress,
  getApplyProgress,
  itemStepId,
  patchApplyProgress,
} from "./apply-progress";
import { leftNotes, planGearMoves, roomNotes, type GearLeft, type WantedGear } from "./gear-move-plan";

// Moving a loadout's or an activity set's gear onto its character, through the Items page's
// move queue. Like an activity set run, it lives in this module so it carries on if the
// player leaves the page, and shows on the apply progress card.

const busyStore = createStore<string | null>(null);

/** Which set or slot is having its gear moved, as the `id` it was started with. */
export function useGearMove(): string | null {
  return useStore(busyStore, null);
}

/**
 * Move `gear` into `character`'s inventory, equipping nothing (see planGearMoves). The
 * card lists what stayed behind and why; with nothing to move, a toast says so.
 */
export async function moveGear(request: {
  id: string;
  /** The set's or loadout's name. */
  name: string;
  gear: readonly WantedGear[];
  /** Shown with what was left behind, such as a set's deleted loadouts. */
  notes?: readonly string[];
  character: ArmoryCharacter;
  armory: Armory;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  queryClient: QueryClient;
}): Promise<void> {
  if (busyStore.get() !== null) return;
  busyStore.set(request.id);
  try {
    await run(request);
  } finally {
    busyStore.set(null);
  }
}

async function run({
  name,
  gear,
  notes = [],
  character,
  armory,
  refreshArmory,
  queryClient,
}: Parameters<typeof moveGear>[0]): Promise<void> {
  // The page's copy can be minutes old, and what fits depends on what's there now.
  await freshArmory(refreshArmory, 0, armory);
  const account = peekInventory(queryClient);
  if (!account) {
    toast.error(`Couldn't move ${name} gear`, "Your inventory hasn't loaded, refresh and try again");
    return;
  }
  const { inventory, membershipId } = account;
  const { moves, left } = planGearMoves(inventory, gear, character.id, {
    annotations: annotationsStore.get(),
    recent: recentlyMoved(),
  });
  if (moves.length === 0) {
    const why = [...leftNotes(left), ...notes];
    if (why.length > 0) toast.warning("Nothing to move", why.join(". "));
    else toast.info(`All of it is already on your ${CLASS_NAMES[character.classType] ?? "character"}`);
    return;
  }

  let stopped = false;
  const session = beginApplyProgress(
    {
      name: `${name} gear`,
      action: "move",
      steps: moves.map(({ item }) => ({
        id: itemStepId(item.key),
        name: item.name,
        icon: item.icon,
        watermark: item.watermark,
        gearTier: item.gearTier,
        masterworked: item.masterworked,
        status: "pending",
      })),
      skipped: [],
    },
    async () => {
      stopped = true;
    },
  );

  const failed: GearLeft[] = [];
  /** Everything that was moved out of the way, for gear that then failed too. */
  const madeRoom: MoveStep[] = [];
  let ran = 0;
  let signedOut = false;
  for (const { item, steps } of moves) {
    if (stopped) break;
    ran++;
    patchApplyProgress(session, { type: "item-start", itemInstanceId: item.key });
    const outcome = await requestMoves(steps, { queryClient, membershipId }, { notify: false });
    const room = steps.slice(0, outcome.ok ? -1 : outcome.done);
    madeRoom.push(...room);
    if (!outcome.ok) failed.push({ name: item.name, reason: outcome.message });
    const vaulted = room.flatMap((s) => (s.to.kind === "vault" ? s.item.name : []));
    patchApplyProgress(session, {
      type: "item",
      result: {
        itemInstanceId: item.key,
        ok: outcome.ok,
        message: outcome.ok ? (vaulted.length > 0 ? vaultedNote(vaulted, (n) => n) : undefined) : outcome.message,
      },
    });
    // Every move after this one would be refused too.
    signedOut = !outcome.ok && outcome.reauth === true;
    if (signedOut) break;
  }

  const cancelled = stopped && ran < moves.length;
  if (ran < moves.length) patchApplyProgress(session, { type: "cancelled" });
  const moved = ran - failed.length;
  const complete = failed.length + left.length + notes.length === 0;
  const finished = cancelled ? "cancelled" : complete ? "ok" : moved > 0 ? "partial" : "fail";
  const summary = [...leftNotes([...left, ...failed]), ...notes, ...roomNotes(madeRoom)];
  if (getApplyProgress()?.session === session) {
    finishApplyProgress(session, finished, summary);
  } else {
    // The card was dismissed, or another apply took it over.
    const title = `Moved ${moved} of ${moves.length + left.length} ${name} items`;
    if (finished === "ok") toast.success(`${name} gear moved`, summary.join(". ") || undefined);
    else toast.warning(title, summary.join(". ") || undefined);
  }

  if (signedOut) return;
  // Hold the page until it knows where things are now: equipping from the old spots fails.
  await freshArmory(refreshArmory, Date.now(), armory);
  // Forgets the finished moves that profile shows, as the Items page would.
  peekInventory(queryClient);
}
