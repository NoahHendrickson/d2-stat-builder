"use client";

import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import type { Armory } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { freshArmory } from "@/lib/armory/fresh-armory";
import type { Manifest } from "@/lib/manifest/load";
import { slotLabelsInSet, type InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import type { ActivitySet } from "./activity-sets";
import { applySavedLoadout } from "./apply-client";
import { runGearJob, type SetRunJob } from "./gear-job";
import {
  fetchInGameLoadouts,
  fullyApplied,
  InGameLoadoutsError,
  settleSnapshot,
} from "./ingame-save";
import {
  socketsAfterApply,
  spotsAfterApply,
  withKnownSockets,
  withKnownSpots,
  type KnownSockets,
  type KnownSpots,
} from "./known-moves";
import { resolveLoadout } from "./resolve";
import type { SavedLoadout } from "./types";

// Running an activity set: for each assigned slot, equip the loadout and snapshot it
// into the slot — the single "Save in-game" flow, repeated. A slot whose loadout can't
// be fully applied is left as it was and the run moves on. The run lives in this
// module (not a component) so it carries on if the player leaves the page.

interface SetRunRequest {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  armory: Armory;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  queryClient: QueryClient;
}

interface SlotResult {
  index: number;
  ok: boolean;
  reason?: string;
}

/**
 * Save every loadout in `set` into its in-game slot, in slot order. Reports one summary
 * toast at the end; each loadout's equip shows on the apply progress card as it runs.
 * A slot gets the name, icon and colour the set chose for it; without a choice it keeps
 * its own (an empty slot gets the first of each).
 */
export async function runActivitySet(request: SetRunRequest): Promise<void> {
  const { set } = request;
  if (set.slots.length === 0) return;
  const job: SetRunJob = { kind: "set-run", setId: set.id, position: 0, total: set.slots.length, stopping: false };
  await runGearJob(job, (update) => run(request, update));
}

async function run(
  { set, loadouts, armory, refreshArmory, manifest, queryClient }: SetRunRequest,
  update: (patch: Partial<SetRunJob>) => void,
): Promise<void> {
  const total = set.slots.length;

  const results: SlotResult[] = [];
  let known: KnownSpots = new Map();
  let knownSockets: KnownSockets = new Map();
  let signedOut = false;
  let stopping = false;
  update({
    stop: () => {
      stopping = true;
      update({ stopping });
    },
  });

  // Start both fetches in parallel, but await the slots first so a dead session or slots
  // error reports immediately instead of waiting out freshArmory retries.
  const armoryPromise = freshArmory(refreshArmory, 0, armory);
  let inGame: InGameLoadoutsResponse;
  try {
    inGame = await fetchInGameLoadouts(set.characterId);
  } catch (err) {
    toast.error(`Couldn't run ${set.name}`, err instanceof Error ? err.message : undefined);
    if (err instanceof InGameLoadoutsError && err.reauth) void handleSessionExpired(queryClient);
    return;
  }
  let baseArmory = await armoryPromise;
  let current = baseArmory;

  for (const [i, assignment] of set.slots.entries()) {
    if (stopping) break;
    update({ position: i + 1 });
    const skip = (reason: string) => results.push({ index: assignment.index, ok: false, reason });

    const saved = loadouts.find((l) => l.id === assignment.loadoutId);
    if (!saved) {
      skip("its loadout was deleted");
      continue;
    }
    const slot = inGame.slots.find((s) => s.index === assignment.index);
    const identifiers = slot && slotLabelsInSet(slot, assignment.labels, inGame.identifiers);
    if (!slot || !identifiers) {
      skip("the slot isn't unlocked on this character");
      continue;
    }
    const character = current.characters.find((c) => c.id === set.characterId);
    if (!character) {
      toast.error(`Couldn't run ${set.name}`, "Its character is no longer on your account");
      return;
    }
    const pieceMap = new Map(current.pieces.map((p) => [p.instanceId, p]));
    const weaponMap = new Map((current.weapons ?? []).map((w) => [w.instanceId, w]));
    const resolved = resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap);
    if (!resolved.actionable) {
      skip(`${saved.loadout.name} has armor that isn't in your inventory`);
      continue;
    }

    const choice = { loadoutIndex: assignment.index, ...identifiers };
    const outcome = await applySavedLoadout({
      saved,
      resolved,
      character,
      armory: current.pieces,
      weapons: current.weapons,
      fashionUnlocks: current.fashionUnlocks,
      manifest,
      queryClient,
      batch: `${set.name}: slot ${assignment.index + 1} (${i + 1} of ${total})`,
      snapshot: choice,
    });
    if (outcome) {
      known = spotsAfterApply(known, current, outcome.equip, set.characterId);
      knownSockets = socketsAfterApply(knownSockets, outcome.items);
    }
    // Cancel on the progress card stops the whole run; this slot counts as not run.
    if (outcome?.cancelled) break;
    // A dropped stream leaves the character's live state unknown: stop rather than racing later slots.
    if (outcome?.unknown) {
      skip(`${saved.loadout.name} lost connection while applying`);
      break;
    }
    let cleanSlot = false;
    if (!outcome) {
      skip(`${saved.loadout.name} couldn't be equipped`);
    } else if (!fullyApplied(outcome)) {
      skip(`${saved.loadout.name} didn't fully apply`);
    } else {
      const snapshot = await settleSnapshot(outcome, set.characterId, choice, queryClient);
      if (snapshot.ok) {
        results.push({ index: assignment.index, ok: true });
        cleanSlot = true;
      } else {
        skip(snapshot.error);
        if (snapshot.reauth) {
          signedOut = true;
          break;
        }
      }
    }

    // Track every move and live socket change locally on clean slots instead of polling
    // Bungie's cached GetProfile; after a failed/partial slot, re-read freshArmory so
    // untracked mid-transfer moves can't poison later slots.
    const last = i === total - 1;
    if (!last) {
      if (cleanSlot) {
        current = withKnownSockets(withKnownSpots(baseArmory, known), knownSockets, manifest);
      } else {
        baseArmory = await freshArmory(refreshArmory, 0, current);
        known = new Map();
        knownSockets = new Map();
        current = baseArmory;
      }
    }
  }

  if (signedOut) return;
  // Leave the page showing what the character ended up wearing.
  void refreshArmory();
  const saved = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  const notRun = total - results.length;
  const details = [
    ...failed.map((r) => `Slot ${r.index + 1}: ${r.reason}`),
    ...(notRun > 0 ? [`Stopped before ${notRun} more`] : []),
  ].join("; ");
  if (failed.length === 0 && notRun === 0) {
    toast.success(`${set.name} saved in-game`, `${saved} ${saved === 1 ? "slot" : "slots"} updated`);
  } else if (saved > 0) {
    toast.warning(`${set.name}: saved ${saved} of ${total} slots`, details);
  } else {
    toast.error(`${set.name}: no slots saved`, details || undefined);
  }
}
