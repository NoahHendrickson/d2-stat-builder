"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import { rereadProfile } from "@/lib/armory/fresh-armory";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { vaultedNote } from "@/lib/bungie/equip-client";
import { annotationsStore } from "@/lib/inventory/annotations";
import { recentlyMoved, requestMoves } from "@/lib/inventory/move-queue";
import type { MoveStep } from "@/lib/inventory/smart-moves";
import { peekInventory, settleMoves } from "@/lib/inventory/use-inventory";
import { toast } from "@/lib/toast";
import {
  beginApplyProgress,
  cancelApplyProgress,
  finishApplyProgress,
  getApplyProgress,
  itemStepId,
  patchApplyProgress,
} from "./apply-progress";
import { runGearJob, type GearMoveJob, type GearMoveTarget } from "./gear-job";
import { leftNotes, planGearMoves, roomNotes, type GearLeft, type WantedGear } from "./gear-move-plan";

// Moving a loadout's or an activity set's gear onto its character, through the Items page's
// move queue. Like an activity set run, it lives in this module so it carries on if the
// player leaves the page, and shows on the apply progress card.

export interface GearMoveRequest {
  /** Whose gear it is, so its own button can show the move and stop it. */
  target: GearMoveTarget;
  /** The set's or loadout's name. */
  name: string;
  gear: readonly WantedGear[];
  /** Shown with what was left behind, such as a set's deleted loadouts. */
  notes?: readonly string[];
  character: ArmoryCharacter;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  queryClient: QueryClient;
}

/**
 * Move `gear` into `character`'s inventory, equipping nothing (see planGearMoves). The
 * card lists what stayed behind and why; with nothing to move, a toast says so.
 */
export async function moveGear(request: GearMoveRequest): Promise<void> {
  const job: GearMoveJob = { kind: "move", target: request.target };
  await runGearJob(job, (update) => run(request, update));
}

async function run(
  { name, gear, notes = [], character, refreshArmory, queryClient }: GearMoveRequest,
  update: (patch: Partial<GearMoveJob>) => void,
): Promise<void> {
  // The page's copy can be minutes old, and what fits depends on what's there now.
  await rereadProfile(refreshArmory, 0);
  settleMoves(queryClient);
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
  const halt = async () => {
    stopped = true;
    update({ stopping: true });
  };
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
      notes: [],
    },
    halt,
  );
  const onCard = () => getApplyProgress()?.session === session;
  // Through the card while it's up, so it shows the stop too.
  update({ stop: () => void (onCard() ? cancelApplyProgress() : halt()) });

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

  update({ stop: undefined });
  const cancelled = stopped && ran < moves.length;
  if (ran < moves.length) patchApplyProgress(session, { type: "cancelled" });
  const moved = ran - failed.length;
  const complete = failed.length + left.length + notes.length === 0;
  const finished = cancelled ? "cancelled" : complete ? "ok" : moved > 0 ? "partial" : "fail";
  const summary = [...leftNotes([...left, ...failed]), ...notes, ...roomNotes(madeRoom)];
  if (onCard()) {
    finishApplyProgress(session, finished, summary);
  } else {
    // The card was dismissed, or another apply took it over.
    const title = `Moved ${moved} of ${moves.length + left.length} ${name} items`;
    if (finished === "ok") toast.success(`${name} gear moved`, summary.join(". ") || undefined);
    else toast.warning(title, summary.join(". ") || undefined);
  }

  if (signedOut) return;
  // Hold the page until it knows where things are now: equipping from the old spots fails.
  await rereadProfile(refreshArmory, Date.now());
  settleMoves(queryClient);
}
