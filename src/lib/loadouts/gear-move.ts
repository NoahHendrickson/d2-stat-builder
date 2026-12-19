"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import { rereadProfile } from "@/lib/armory/fresh-armory";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { vaultedNote } from "@/lib/bungie/equip-client";
import { annotationsStore } from "@/lib/inventory/annotations";
import type { ManagerInventory } from "@/lib/inventory/build";
import { applyLocks, lockOps } from "@/lib/inventory/lock-queue";
import { recentlyMoved, requestMoves, type MoveOutcome } from "@/lib/inventory/move-queue";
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
  replacePendingMoves,
} from "./apply-progress";
import { runGearJob, type GearMoveJob, type GearMoveTarget } from "./gear-job";
import { leftNotes, planGearMoves, roomNotes, weaponReplacements, type GearLeft, type GearMovePlan, type WantedGear } from "./gear-move-plan";
import { checkDisplacements } from "./set-staging";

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
 * Move `gear` into `character`'s inventory, leaving their outfit alone. The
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
  const profile = await rereadProfile(refreshArmory, 0);
  settleMoves(queryClient);
  const account = peekInventory(queryClient);
  if (!profile || profile.incomplete || !account) {
    toast.error(`Couldn't move ${name} gear`, "Couldn't refresh your inventory. Try again.");
    return;
  }
  const { membershipId } = account;
  const withLocks = (inventory: ManagerInventory) => applyLocks(inventory, lockOps.get().filter(op => op.locked));
  let inventory = withLocks(account.inventory);
  const context = {
    annotations: annotationsStore.get(),
    recent: recentlyMoved(),
    replacements: weaponReplacements(inventory),
  };
  let { moves, left } = planGearMoves(inventory, gear, character.id, context);
  if (moves.length === 0) {
    const why = [...leftNotes(left, inventory), ...notes];
    if (why.length > 0) toast.warning("Nothing to move", why.join(". "));
    else toast.info(`All of it is already on your ${CLASS_NAMES[character.classType] ?? "character"}`);
    return;
  }

  let stopped = false;
  const halt = async () => {
    stopped = true;
    update({ stopping: true });
  };
  const pendingSteps = (moves: GearMovePlan["moves"]) => moves.map(({ item }) => ({
    id: itemStepId(item.key),
    name: item.name,
    icon: item.icon,
    watermark: item.watermark,
    gearTier: item.gearTier,
    masterworked: item.masterworked,
    status: "pending" as const,
  }));
  const session = beginApplyProgress(
    {
      name: `${name} gear`,
      action: "move",
      steps: pendingSteps(moves),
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
  const attempted = new Set<string>();
  let signedOut = false;
  while (moves.length && !stopped) {
    const { item, steps } = moves.shift()!;
    attempted.add(item.key);
    patchApplyProgress(session, { type: "item-start", itemInstanceId: item.key });
    const error = checkDisplacements(steps.filter(s => s.replaces), queryClient, membershipId);
    const outcome: MoveOutcome = error ? { ok: false, title: "", message: error, done: 0 }
      : await requestMoves(steps, { queryClient, membershipId }, { notify: false });
    const room = steps.slice(0, outcome.ok ? -1 : outcome.done);
    madeRoom.push(...room);
    if (!outcome.ok) failed.push({ instanceId: item.key, name: item.name, reason: outcome.message });
    const vaulted = room.flatMap((s) => (s.to.kind === "vault" ? s.item.name : []));
    patchApplyProgress(session, {
      type: "item",
      result: {
        itemInstanceId: item.key,
        ok: outcome.ok,
        message: outcome.ok ? (vaulted.length > 0 ? vaultedNote(vaulted, (n) => n) : undefined) : outcome.message,
      },
    });
    if (outcome.ok) continue;
    // Use the queue's receipts, including a failed transfer that reached the vault.
    // A refused move can leave a pocket free or use up the last transit space.
    const current = peekInventory(queryClient);
    if (!current || current.membershipId !== membershipId) {
      signedOut = true;
      break;
    }
    inventory = withLocks(current.inventory);
    signedOut = outcome.reauth === true;
    if (stopped || signedOut) break;
    const remaining = gear.filter(g => !g.instanceId || !attempted.has(g.instanceId));
    ({ moves, left } = planGearMoves(inventory, remaining, character.id, { ...context, pinned: attempted }));
    replacePendingMoves(session, pendingSteps(moves));
  }

  update({ stop: undefined });
  const cancelled = stopped && moves.length > 0;
  if (moves.length) patchApplyProgress(session, { type: "cancelled" });
  const moved = attempted.size - failed.length;
  const complete = failed.length + left.length + notes.length === 0;
  const finished = cancelled ? "cancelled" : complete ? "ok" : moved > 0 ? "partial" : "fail";
  const summary = [...leftNotes([...left, ...failed], inventory), ...notes, ...roomNotes(madeRoom, account.inventory)];
  if (onCard()) {
    finishApplyProgress(session, finished, summary);
  } else {
    // The card was dismissed, or another apply took it over.
    const title = `Moved ${moved} of ${attempted.size + moves.length + left.length} ${name} items`;
    if (finished === "ok") toast.success(`${name} gear moved`, summary.join(". ") || undefined);
    else toast.warning(title, summary.join(". ") || undefined);
  }

  if (signedOut) return;
  // Hold the page until it knows where things are now: equipping from the old spots fails.
  await rereadProfile(refreshArmory, Date.now());
  settleMoves(queryClient);
}
