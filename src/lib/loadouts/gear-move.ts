"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import { rereadProfile, rereadProfileResult } from "@/lib/armory/fresh-armory";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { vaultedNote } from "@/lib/bungie/equip-client";
import { requestMoves } from "@/lib/inventory/move-queue";
import { locate } from "@/lib/inventory/moves";
import type { MoveStep } from "@/lib/inventory/smart-moves";
import { settleMoves } from "@/lib/inventory/use-inventory";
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
import { leftNotes, planGearMoves, roomNotes, type GearLeft, type GearMovePlan, type WantedGear } from "./gear-move-plan";
import { checkDisplacements, gearInventory } from "./set-staging";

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
  const attempted = new Set<string>();
  const plan = async (original?: ReadonlyMap<string, string>, since = 0) => {
    const profile = await rereadProfileResult(refreshArmory, since);
    if (!profile || profile.data.incomplete) return;
    if (since && (!profile.mintedAt || profile.mintedAt < since)) return;
    settleMoves(queryClient);
    const account = gearInventory(queryClient, original);
    if (!account) return;
    const remaining = gear.filter(g => !g.instanceId || !attempted.has(g.instanceId));
    return { ...account, ...planGearMoves(account.inventory, remaining, character.id, { ...account.context, pinned: attempted }) };
  };
  const account = await plan();
  if (!account) {
    toast.error(`Couldn't move ${name} gear`, "Couldn't refresh your inventory. Try again.");
    return;
  }
  const { membershipId } = account;
  let pending = account;
  const toastText = (lines: string[]) =>
    (lines.length > 4 ? [...lines.slice(0, 3), `+${lines.length - 3} more`] : lines).join(". ");
  if (account.moves.length === 0) {
    const why = [...leftNotes(account.left, account.inventory), ...notes];
    if (why.length > 0) toast.warning("Nothing to move", toastText(why));
    else toast.info(`All of it is already on your ${CLASS_NAMES[character.classType] ?? "character"}`);
    return;
  }

  let stopped = false;
  const halt = async () => {
    stopped = true;
    update({ stopping: true });
  };
  const pendingSteps = (moves: GearMovePlan["moves"]) => moves.map(({ item }) => {
    const { key, name, icon, watermark, gearTier, masterworked } = item;
    return { id: itemStepId(key), name, icon, watermark, gearTier, masterworked, status: "pending" as const };
  });
  const session = beginApplyProgress(
    {
      name: `${name} gear`,
      action: "move",
      steps: pendingSteps(account.moves),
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
  let interrupted = false;
  while (pending.moves.length && !stopped) {
    const { item, steps } = pending.moves.shift()!;
    attempted.add(item.key);
    patchApplyProgress(session, { type: "item-start", itemInstanceId: item.key });
    const error = checkDisplacements(steps.filter(s => s.replaces), queryClient, membershipId);
    let outcome = error ? { ok: false as const, message: error, done: 0 }
      : await requestMoves(steps, { queryClient, membershipId }, { notify: false });
    const room = steps.slice(0, outcome.ok ? -1 : outcome.done);
    madeRoom.push(...room);
    if (!outcome.ok) {
      // A lost response or full slot can invalidate the space needed for the next swap.
      const current = "reauth" in outcome && outcome.reauth ? undefined : await plan(account.context.replacements, error ? 0 : Date.now());
      if (current?.membershipId === membershipId) {
        pending = current;
        const place = locate(current.inventory, item.key)?.place;
        if (place?.kind === "character" && place.characterId === character.id) outcome = { ok: true };
        replacePendingMoves(session, pendingSteps(current.moves));
      } else {
        interrupted = true;
        const last = gearInventory(queryClient);
        if (last?.membershipId === membershipId) pending = { ...pending, inventory: last.inventory };
      }
    }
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
    if (interrupted) break;
  }

  update({ stop: undefined });
  const { inventory, moves, left } = pending;
  const cancelled = stopped && moves.length > 0;
  if (moves.length) patchApplyProgress(session, { type: "cancelled" });
  const moved = attempted.size - failed.length;
  const complete = failed.length + left.length + notes.length === 0;
  const finished = cancelled ? "cancelled" : complete ? "ok" : moved > 0 ? "partial" : "fail";
  const summary = [...leftNotes([...left, ...failed], inventory), ...notes, ...roomNotes(madeRoom, account.inventory)];
  if (interrupted) summary.unshift("Stopped because your inventory could not be verified. Locations are the last known ones.");
  if (onCard()) {
    finishApplyProgress(session, finished, summary);
  } else {
    // The card was dismissed, or another apply took it over.
    const title = `Moved ${moved} of ${attempted.size + moves.length + left.length} ${name} items`;
    if (finished === "ok") toast.success(`${name} gear moved`, toastText(summary) || undefined);
    else toast.warning(title, toastText(summary) || undefined);
  }

  if (interrupted) return;
  // Hold the page until it knows where things are now: equipping from the old spots fails.
  await rereadProfile(refreshArmory, Date.now());
  settleMoves(queryClient);
}
