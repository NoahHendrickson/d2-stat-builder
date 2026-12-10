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
import { dismissApplyProgress } from "./apply-progress";
import { compileLoadout } from "./compile-loadout";
import { runGearJob, type SetRunJob, type SetSlotProgress } from "./gear-job";
import {
  createLoadoutActionGap,
  equipInGameSlot,
  fetchInGameLoadouts,
  fullyApplied,
  holdSlotsSettling,
  InGameLoadoutsError,
  isSlotsFreshForSkip,
  recordSlotWrite,
  relabelInGameSlot,
  settleSnapshot,
  slotSnapshotLanded,
} from "./ingame-save";
import {
  confirmedSockets,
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

type RunnableSlot = Exclude<SetSlotPlan, { kind: "blocked" }>;
type SlotOutcome =
  | { status: "pending" | "active" | "updated" | "relabeled" | "matched" }
  | { status: "failed"; reason: string };

/** Pure summary message for the end-of-run toast, derived directly from the slot list. */
export function summarizeRun(
  setName: string,
  slots: readonly SetSlotProgress[],
  lastEquipFailure?: string,
): { level: "success" | "warning" | "error"; title: string; description?: string } {
  const total = slots.length;
  const updated = slots.filter((s) => s.status === "updated").length;
  const relabeled = slots.filter((s) => s.status === "relabeled").length;
  const matched = slots.filter((s) => s.status === "matched").length;
  const failed = slots.filter(
    (s): s is Extract<SetSlotProgress, { status: "failed" }> => s.status === "failed",
  );
  const notRun = slots.filter((s) => s.status === "pending" || s.status === "active").length;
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
  const { set, loadouts } = request;
  if (set.slots.length === 0) return false;
  const slots: SetSlotProgress[] = set.slots.map((s) => ({
    index: s.index,
    name: loadouts.find((l) => l.id === s.loadoutId)?.loadout.name ?? `Slot ${s.index + 1}`,
    status: "pending",
  }));
  const job: SetRunJob = {
    kind: "set-run",
    setId: set.id,
    setName: set.name,
    position: 0,
    total: set.slots.length,
    phase: "Checking in-game slots…",
    slots,
    stopping: false,
  };
  return (await runGearJob(job, (update) => run(request, slots, update))) === true;
}

async function run(
  { set, loadouts, armory, refreshArmory, manifest, queryClient, forceAll }: SetRunRequest,
  initialSlots: readonly SetSlotProgress[],
  update: (patch: Partial<SetRunJob>) => void,
): Promise<boolean> {
  let slots: SetSlotProgress[] = [...initialSlots];
  const settle = (index: number, outcome: SlotOutcome) => {
    slots = slots.map((s) =>
      s.index === index ? ({ index: s.index, name: s.name, ...outcome } as SetSlotProgress) : s,
    );
    update({ slots });
  };

  let known: KnownSpots = new Map();
  let knownSockets: KnownSockets = new Map();
  let signedOut = false;
  let stopping = false;
  let cancelled = false;
  let attemptedWrite = false;
  let touchedGear = false;
  dismissApplyProgress();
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

  for (const entry of plans) {
    if (entry.kind === "blocked") {
      settle(entry.index, { status: "failed", reason: entry.reason });
      continue;
    }
    lastRunnable = entry;
    if (entry.kind === "exact") {
      settle(entry.index, { status: "matched" });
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
  update({ total: Math.max(workTotal, 1), position: 0, phase: undefined });
  const actionGap = createLoadoutActionGap();
  let stepPos = 0;
  let lastEquipFailure: string | undefined;

  // Hold the character as settling while this run mutates slots so "Save as set" and
  // slot copying stay locked until the end-of-run re-read confirms with Bungie.
  const releaseSettling = workTotal > 0 ? holdSlotsSettling(set.characterId) : undefined;

  try {
    // Phase 1: fast relabel-only updates (1 PATCH each, no gear or mod changes).
    for (const { index, identifiers } of toRelabel) {
      if (stopping) break;
      stepPos++;
      settle(index, { status: "active" });
      update({ position: stepPos, phase: `Relabeling slot ${index + 1}…` });
      await actionGap.wait();
      if (stopping) {
        settle(index, { status: "pending" });
        break;
      }
      attemptedWrite = true;
      const relabel = await relabelInGameSlot({
        characterId: set.characterId,
        choice: { loadoutIndex: index, ...identifiers },
        queryClient,
      });
      actionGap.mark();
      if (relabel.ok) {
        settle(index, { status: "relabeled" });
      } else {
        settle(index, { status: "failed", reason: relabel.error });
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
      settle(index, { status: "active" });
      update({ position: stepPos, phase: undefined });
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
        quiet: true,
        snapshot: choice,
        known: knownSockets,
      });
      recordSlotWrite(set.characterId);
      if (outcome) {
        known = spotsAfterApply(known, current, outcome.equip, set.characterId);
        knownSockets = socketsAfterApply(knownSockets, outcome.items);
      }
      if (outcome?.cancelled) {
        settle(index, { status: "pending" });
        cancelled = true;
        break;
      }
      if (outcome?.unknown) {
        settle(index, { status: "failed", reason: `${saved.loadout.name} lost connection while applying` });
        break;
      }
      if (outcome?.cancelRequested) {
        // Cancel was pressed after SnapshotLoadout had already started: finish recording
        // this slot, then stop before touching the next one.
        stopping = true;
        update({ stopping: true });
      }
      let cleanSlot = false;
      if (!outcome) {
        settle(index, { status: "failed", reason: `${saved.loadout.name} couldn't be equipped` });
      } else if (!fullyApplied(outcome)) {
        settle(index, { status: "failed", reason: `${saved.loadout.name} didn't fully apply` });
      } else {
        const snapshot = await settleSnapshot(outcome, set.characterId, choice, queryClient);
        actionGap.mark();
        if (snapshot.ok) {
          current = withKnownSockets(withKnownSpots(baseArmory, known), knownSockets, manifest);
          const updatedChar = current.characters.find((c) => c.id === set.characterId)!;
          slotSnapshotLanded({
            queryClient,
            character: updatedChar,
            choice,
            pieces: current.pieces,
            weapons: current.weapons ?? [],
          });
          settle(index, { status: "updated" });
          cleanSlot = true;
        } else {
          settle(index, { status: "failed", reason: snapshot.error });
          if (snapshot.reauth) {
            signedOut = true;
            break;
          }
        }
      }

      const last = i === orderedApply.length - 1;
      if (!cleanSlot && !last) {
        baseArmory = await freshArmory(refreshArmory, 0, current);
        known = new Map();
        // Bungie's own answers still hold when the slot reported where it left its items;
        // the profile just read can lag them. A slot that ended without saying (an error
        // mid-stream) may have changed any of them, so none are trusted.
        knownSockets = outcome?.items ? confirmedSockets(knownSockets) : new Map();
        current = withKnownSockets(baseArmory, knownSockets, manifest);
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
        update({ phase: `Equipping slot ${lastRunnable.index + 1}…` });
        await actionGap.wait();
        if (!stopping) {
          // Once the single equip request goes out it cannot be aborted — hide Stop.
          update({ stop: undefined });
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
        }
      } else {
        const character = current.characters.find((c) => c.id === set.characterId)!;
        const resolved = resolveLoadout(lastRunnable.saved.loadout, pieceMap, manifest, weaponMap);
        update({ phase: undefined });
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
          quiet: true,
          known: knownSockets,
        });
        if (!outcome || !fullyApplied(outcome)) {
          lastEquipFailure = `Couldn't equip slot ${lastRunnable.index + 1}`;
        }
      }
    }
  } finally {
    releaseSettling?.();
    if (!signedOut && touchedGear) void refreshArmory();
  }

  if (signedOut) return attemptedWrite;
  const summary = summarizeRun(set.name, slots, lastEquipFailure);
  toast[summary.level](summary.title, summary.description);
  return attemptedWrite;
}
