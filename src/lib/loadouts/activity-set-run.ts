"use client";

import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import type { Armory } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { freshArmory } from "@/lib/armory/fresh-armory";
import type { Manifest } from "@/lib/manifest/load";
import type { InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import type { ActivitySet } from "./activity-sets";
import { applySavedLoadout } from "./apply-client";
import { compileLoadout } from "./compile-loadout";
import { runGearJob, type SetRunJob } from "./gear-job";
import {
  createLoadoutActionGap,
  equipInGameSlot,
  fetchInGameLoadouts,
  fullyApplied,
  InGameLoadoutsError,
  isSlotsFreshForSkip,
  recordSlotWrite,
  relabelInGameSlot,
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
import { allSlotItemsOnCharacter, planSetSlots, type SetSlotPlan } from "./slot-match";
import { canSafelyReorder, initialSlotState, orderSlots } from "./slot-order";
import type { SavedLoadout } from "./types";

// Running an activity set: skip slots whose fresh in-game copy already matches on-character
// (unless `forceAll` is set), relabel slots whose gear/mods match via PATCH, and reorder
// remaining applies when all loadouts are fully specified. Always ends with the character
// wearing the last runnable slot's loadout (run last, equipped in one call if still on the
// character, or applied without snapshotting if an earlier slot vaulted a piece).
// Lives in this module so it carries on if the player leaves the page.

interface SetRunRequest {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  armory: Armory;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  queryClient: QueryClient;
  /** When true, re-apply and re-snapshot every slot even if it already matches in-game. */
  forceAll: boolean;
}

export interface SlotResult {
  index: number;
  kind: "updated" | "relabeled" | "matched" | "failed";
  reason?: string;
}

type RunnableSlot = Exclude<SetSlotPlan, { kind: "blocked" }>;

/** Pure summary message for the end-of-run toast. */
export function summarizeRun(
  setName: string,
  total: number,
  results: readonly SlotResult[],
  lastEquipFailure?: string,
): { level: "success" | "warning" | "error"; title: string; description?: string } {
  const updated = results.filter((r) => r.kind === "updated").length;
  const relabeled = results.filter((r) => r.kind === "relabeled").length;
  const matched = results.filter((r) => r.kind === "matched").length;
  const failed = results.filter((r) => r.kind === "failed");
  const notRun = total - results.length;
  const succeeded = updated + relabeled + matched;
  const summaryParts = [
    updated > 0 ? `${updated} ${updated === 1 ? "slot" : "slots"} updated` : null,
    relabeled > 0 ? `${relabeled} relabeled` : null,
    matched > 0 ? `${matched} already matched` : null,
  ].filter(Boolean);
  const details = [
    ...failed.map((r) => `Slot ${r.index + 1}: ${r.reason}`),
    ...(notRun > 0 ? [`Stopped before ${notRun} more`] : []),
    ...(lastEquipFailure ? [lastEquipFailure] : []),
  ].join("; ");

  if (failed.length === 0 && notRun === 0 && !lastEquipFailure) {
    if (updated === 0 && relabeled === 0 && matched > 0) {
      return {
        level: "success",
        title: `${setName} is already up to date`,
        description: `${matched} ${matched === 1 ? "slot" : "slots"} matched`,
      };
    }
    return {
      level: "success",
      title: `${setName} saved in-game`,
      description: summaryParts.join(", "),
    };
  }
  if (succeeded > 0) {
    return {
      level: "warning",
      title: `${setName}: ${succeeded} of ${total} slots ready`,
      description: [...summaryParts, details].filter(Boolean).join(" · "),
    };
  }
  return {
    level: "error",
    title: `${setName}: no slots saved`,
    description: details || undefined,
  };
}

/**
 * Save every loadout in `set` into its in-game slot. Returns true if any in-game slot
 * write was attempted (updated, relabeled, or started before a dropped stream) so the
 * caller knows whether to re-read slots.
 */
export async function runActivitySet(request: SetRunRequest): Promise<boolean> {
  const { set } = request;
  if (set.slots.length === 0) return false;
  const job: SetRunJob = { kind: "set-run", setId: set.id, position: 0, total: set.slots.length, stopping: false };
  return (await runGearJob(job, (update) => run(request, update))) === true;
}

async function run(
  { set, loadouts, armory, refreshArmory, manifest, queryClient, forceAll }: SetRunRequest,
  update: (patch: Partial<SetRunJob>) => void,
): Promise<boolean> {
  const results: SlotResult[] = [];
  let known: KnownSpots = new Map();
  let knownSockets: KnownSockets = new Map();
  let signedOut = false;
  let stopping = false;
  let cancelled = false;
  let attemptedWrite = false;
  let touchedGear = false;
  update({
    stop: () => {
      stopping = true;
      update({ stopping });
    },
  });

  // Start both fetches in parallel, awaiting slots first so a dead session or slots error
  // reports immediately instead of waiting out freshArmory retries.
  const armoryPromise = freshArmory(refreshArmory, 0, armory);
  let inGame: InGameLoadoutsResponse;
  try {
    inGame = await fetchInGameLoadouts(set.characterId);
  } catch (err) {
    toast.error(`Couldn't run ${set.name}`, err instanceof Error ? err.message : undefined);
    if (err instanceof InGameLoadoutsError && err.reauth) void handleSessionExpired(queryClient);
    return false;
  }
  const slotsReceivedAt = Date.now();
  let baseArmory = await armoryPromise;
  let current = baseArmory;

  const initialCharacter = current.characters.find((c) => c.id === set.characterId);
  if (!initialCharacter) {
    toast.error(`Couldn't run ${set.name}`, "Its character is no longer on your account");
    return false;
  }

  const canSkip = !forceAll && isSlotsFreshForSkip(set.characterId, inGame, slotsReceivedAt);
  const plans = planSetSlots({
    set,
    loadouts,
    inGame,
    armory: current,
    character: initialCharacter,
    manifest,
    trustSlots: canSkip,
  });

  const toRelabel: RunnableSlot[] = [];
  const toApply: RunnableSlot[] = [];
  let lastRunnable: RunnableSlot | undefined;
  const fail = (index: number, reason: string) => results.push({ index, kind: "failed", reason });

  for (const entry of plans) {
    if (entry.kind === "blocked") {
      fail(entry.index, entry.reason);
      continue;
    }
    lastRunnable = entry;
    if (entry.kind === "exact") {
      results.push({ index: entry.index, kind: "matched" });
    } else if (entry.kind === "relabel-only") {
      toRelabel.push(entry);
    } else {
      toApply.push(entry);
    }
  }

  // Only reorder when every loadout being applied specifies weapons, subclass, and
  // artifact so reordering never changes what an unset slot inherits.
  const orderedApply =
    toApply.length > 1 && canSafelyReorder(toApply.map((s) => s.resolved), initialCharacter)
      ? orderSlots(
          toApply.map((item) => {
            const compiled = compileLoadout({
              saved: item.saved,
              resolved: item.resolved,
              character: initialCharacter,
              owned: current.pieces,
              weapons: current.weapons ?? [],
              fashionUnlocks: current.fashionUnlocks,
              manifest,
            });
            return { item, targets: compiled.targets, gearIds: compiled.gearIds };
          }),
          initialSlotState(current, initialCharacter),
          lastRunnable ? toApply.findIndex((s) => s.index === lastRunnable!.index) : undefined,
        )
      : toApply;

  const workTotal = toRelabel.length + orderedApply.length;
  update({ total: Math.max(workTotal, 1), position: 0 });
  const actionGap = createLoadoutActionGap();
  let stepPos = 0;
  let lastEquipFailure: string | undefined;

  try {
    // Phase 1: fast relabel-only updates (1 PATCH each, no gear or mod changes).
    for (const { index, identifiers } of toRelabel) {
      if (stopping) break;
      stepPos++;
      update({ position: stepPos });
      await actionGap.wait();
      attemptedWrite = true;
      const relabel = await relabelInGameSlot({
        characterId: set.characterId,
        choice: { loadoutIndex: index, ...identifiers },
        queryClient,
      });
      actionGap.mark();
      if (relabel.ok) {
        results.push({ index, kind: "relabeled" });
      } else {
        fail(index, relabel.error);
        if (relabel.reauth) {
          signedOut = true;
          break;
        }
      }
    }

    // Phase 2: full equip + plug + snapshot for slots that need gear/mod changes.
    for (const [i, { index, saved, identifiers }] of orderedApply.entries()) {
      if (stopping || signedOut) break;
      stepPos++;
      update({ position: stepPos });
      const character = current.characters.find((c) => c.id === set.characterId)!;
      const pieceMap = new Map(current.pieces.map((p) => [p.instanceId, p]));
      const weaponMap = new Map((current.weapons ?? []).map((w) => [w.instanceId, w]));
      const resolved = resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap);

      const choice = { loadoutIndex: index, ...identifiers };
      attemptedWrite = true;
      touchedGear = true;
      recordSlotWrite(set.characterId);
      const outcome = await applySavedLoadout({
        saved,
        resolved,
        character,
        armory: current.pieces,
        weapons: current.weapons,
        fashionUnlocks: current.fashionUnlocks,
        manifest,
        queryClient,
        batch: `${set.name}: slot ${index + 1} (${stepPos} of ${workTotal})`,
        snapshot: choice,
      });
      recordSlotWrite(set.characterId);
      if (outcome) {
        known = spotsAfterApply(known, current, outcome.equip, set.characterId);
        knownSockets = socketsAfterApply(knownSockets, outcome.items);
      }
      if (outcome?.cancelled) {
        cancelled = true;
        break;
      }
      if (outcome?.unknown) {
        fail(index, `${saved.loadout.name} lost connection while applying`);
        break;
      }
      let cleanSlot = false;
      if (!outcome) {
        fail(index, `${saved.loadout.name} couldn't be equipped`);
      } else if (!fullyApplied(outcome)) {
        fail(index, `${saved.loadout.name} didn't fully apply`);
      } else {
        const snapshot = await settleSnapshot(outcome, set.characterId, choice, queryClient);
        actionGap.mark();
        if (snapshot.ok) {
          results.push({ index, kind: "updated" });
          cleanSlot = true;
        } else {
          fail(index, snapshot.error);
          if (snapshot.reauth) {
            signedOut = true;
            break;
          }
        }
      }

      const last = i === orderedApply.length - 1;
      if (cleanSlot) {
        current = withKnownSockets(withKnownSpots(baseArmory, known), knownSockets, manifest);
      } else if (!last) {
        baseArmory = await freshArmory(refreshArmory, 0, current);
        known = new Map();
        knownSockets = new Map();
        current = baseArmory;
      }
    }

    // Phase 3: always end up wearing the last runnable slot's loadout. If it wasn't in
    // `orderedApply` (matched or relabel-only — even if only its relabel PATCH failed),
    // equip it in one call when all its gear is still on the character, or fall back to
    // applying it without a snapshot if an earlier slot vaulted a piece.
    const lastWasSkipped = lastRunnable && lastRunnable.kind !== "apply";
    if (!stopping && !cancelled && !signedOut && lastRunnable && lastWasSkipped) {
      const pieceMap = new Map(current.pieces.map((p) => [p.instanceId, p]));
      const weaponMap = new Map((current.weapons ?? []).map((w) => [w.instanceId, w]));
      const onCharacter = allSlotItemsOnCharacter(lastRunnable.slot, set.characterId, pieceMap, weaponMap);
      if (onCharacter) {
        await actionGap.wait();
        const equipped = await equipInGameSlot(set.characterId, lastRunnable.index);
        actionGap.mark();
        if (equipped.ok) {
          touchedGear = true;
        } else if (equipped.reauth) {
          signedOut = true;
          void handleSessionExpired(queryClient);
        } else {
          lastEquipFailure = `Couldn't equip slot ${lastRunnable.index + 1}: ${equipped.error}`;
        }
      } else {
        const character = current.characters.find((c) => c.id === set.characterId)!;
        const resolved = resolveLoadout(lastRunnable.saved.loadout, pieceMap, manifest, weaponMap);
        touchedGear = true;
        const outcome = await applySavedLoadout({
          saved: lastRunnable.saved,
          resolved,
          character,
          armory: current.pieces,
          weapons: current.weapons,
          fashionUnlocks: current.fashionUnlocks,
          manifest,
          queryClient,
          batch: `${set.name}: equipping slot ${lastRunnable.index + 1}`,
        });
        if (!outcome || !fullyApplied(outcome)) {
          lastEquipFailure = `Couldn't equip slot ${lastRunnable.index + 1}`;
        }
      }
    }
  } finally {
    if (!signedOut && touchedGear) void refreshArmory();
  }

  if (signedOut) return attemptedWrite;
  const summary = summarizeRun(set.name, set.slots.length, results, lastEquipFailure);
  toast[summary.level](summary.title, summary.description);
  return attemptedWrite;
}
