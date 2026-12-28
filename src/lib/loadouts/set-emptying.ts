"use client";

// The last step of running an activity set: delete what's in the slots it keeps empty.
// Bungie can't undo this, so it only deletes a loadout the player confirmed that is still
// there in a read Bungie built after the run began.
import type { QueryClient } from "@tanstack/react-query";
import { sameInGameSlot, type InGameLoadoutSlot } from "../bungie/ingame-loadouts";
import type { SetRunJob, SlotOutcome } from "./gear-job";
import { clearInGameSlots, rereadInGameSlots } from "./ingame-save";

/** Split the confirmed slots into those `read` shows unchanged and what became of the rest. */
export function confirmDeletions(
  emptying: readonly InGameLoadoutSlot[],
  read: { slots: readonly InGameLoadoutSlot[] } | undefined,
) {
  const doomed: InGameLoadoutSlot[] = [];
  const skipped: { index: number; outcome: SlotOutcome }[] = [];
  for (const slot of emptying) {
    const { index } = slot;
    const held = read?.slots.find((s) => s.index === index);
    if (!held) {
      skipped.push({ index, outcome: { status: "failed", reason: "Couldn't confirm what's in it, so it wasn't deleted" } });
    } else if (held.empty) {
      skipped.push({ index, outcome: { status: "matched", warnings: [] } });
    } else if (!sameInGameSlot(held, slot)) {
      skipped.push({ index, outcome: { status: "failed", reason: "Its loadout changed, so it wasn't deleted" } });
    } else {
      doomed.push(slot);
    }
  }
  return { doomed, skipped };
}

interface EmptyRequest {
  characterId: string;
  /** The loadouts the player confirmed deleting. */
  emptying: readonly InGameLoadoutSlot[];
  /** Another slot, or the final equip, failed. Then nothing is deleted. */
  incomplete: boolean;
  /** When the run began; the read before deleting has to be newer. */
  since: number;
  /** Steps of the run before this one. */
  stepsBefore: number;
  queryClient: QueryClient;
  /** Bungie's gap after the run's last loadout action. */
  actionGap: { wait: () => Promise<void> };
  stopped: () => boolean;
  settle: (index: number, outcome: SlotOutcome) => void;
  update: (patch: Partial<SetRunJob>) => void;
}

/** Delete the confirmed loadouts that are still there. The caller offers Stop; it goes once deleting starts. */
export async function emptyKeptSlots({
  characterId, emptying, incomplete, since, stepsBefore, queryClient, actionGap, stopped, settle, update,
}: EmptyRequest): Promise<{ wrote: boolean; signedOut: boolean }> {
  const nothing = { wrote: false, signedOut: false };
  if (!emptying.length || stopped()) return nothing;
  if (incomplete) {
    for (const { index } of emptying) {
      settle(index, { status: "failed", reason: "Not deleted, because the rest of the set didn't fully apply" });
    }
    return nothing;
  }
  update({ phase: "Checking the slots to empty…" });
  // The gap comes first, so nothing but the delete follows the read.
  await actionGap.wait();
  const read = await rereadInGameSlots(queryClient, characterId, since, { verification: { matches: () => true } });
  if (stopped()) return nothing;
  const { doomed, skipped } = confirmDeletions(emptying, read);
  for (const { index, outcome } of skipped) settle(index, outcome);
  if (!doomed.length) return nothing;

  const start = (done: number) => {
    if (done === doomed.length) return;
    const { index } = doomed[done];
    settle(index, { status: "active" });
    update({ position: stepsBefore + done + 1, phase: `Emptying slot ${index + 1}…` });
  };
  update({ total: stepsBefore + doomed.length, stop: undefined });
  start(0);
  const { failure } = await clearInGameSlots({
    characterId,
    indexes: doomed.map((s) => s.index),
    queryClient,
    onProgress: (done) => {
      settle(doomed[done - 1].index, { status: "emptied" });
      start(done);
    },
  });
  if (failure) settle(failure.index, { status: "failed", reason: failure.error });
  // clearInGameSlots handles the sign-out itself.
  return { wrote: true, signedOut: !!failure?.reauth };
}
