"use client";

import { setSlotPolicy } from "./apply-policy";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import type { Armory } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { freshArmory, readProfileOnce } from "@/lib/armory/fresh-armory";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "./activity-sets";
import { disabledModWarnings } from "./compile-loadout";
import { applySavedLoadout } from "./apply-client";
import { dismissApplyProgress } from "./apply-progress";
import { settleMoves } from "../inventory/use-inventory";
import { runGearJob, type SetRunJob, type SetSlotProgress } from "./gear-job";
import {
  clearInGameSlots,
  createLoadoutActionGap,
  equipInGameSlot,
  fetchInGameLoadouts,
  fullyApplied,
  holdSlotsSettling,
  isReadNewerThanWrite,
  mintedAfterWrite,
  recordSlotWrite,
  relabelInGameSlot,
  slotSnapshotLanded,
  type SlotsRead,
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
import { applyStuck, checkForRun, isOptionalWeapon, previewStillHolds, type SetCheck } from "./set-check";
import { describeLeft } from "./gear-move-plan";
import { stageRotationSlot, stageSet, type RotationSlot } from "./set-staging";
import { safeWholeSlot, verifySet, wearing } from "./set-verification";
import { offCharacterItem, type SetSlotPlan } from "./slot-match";
import { initialSlotState, orderSlots, reorderPolicy } from "./slot-order";
import type { SavedLoadout } from "./types";

// Running an activity set: skip slots whose fresh in-game copy already matches on-character
// (unless `forceAll` is set), relabel slots whose gear/mods match via PATCH, and reorder
// remaining applies when all loadouts are fully specified. Always ends with the character
// wearing the last runnable slot's loadout (run last, equipped in one call if still on the
// character, or applied without snapshotting if an earlier slot vaulted a piece). Then
// deletes what's in the slots the set keeps empty, unless the run stopped early.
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
  preview?: SetCheck;
}

type RunnableSlot = Exclude<SetSlotPlan, { kind: "blocked" }>;
type RunSlot = SetSlotProgress & { warnings?: string[] };
type SlotOutcome =
  | { status: "pending" | "active" | "emptied" }
  | { status: "updated" | "relabeled" | "matched"; warnings: string[] }
  | { status: "failed"; reason: string };

/** Pure summary message for the end-of-run toast, derived directly from the slot list. */
export function summarizeRun(
  setName: string,
  slots: readonly RunSlot[],
  lastEquipFailure?: string,
): { level: "success" | "warning" | "error"; title: string; description?: string } {
  const total = slots.length;
  const updated = slots.filter((s) => s.status === "updated").length;
  const relabeled = slots.filter((s) => s.status === "relabeled").length;
  const emptied = slots.filter((s) => s.status === "emptied").length;
  const matched = slots.filter((s) => s.status === "matched").length;
  const failed = slots.filter(
    (s): s is Extract<SetSlotProgress, { status: "failed" }> => s.status === "failed",
  );
  const notRun = slots.filter((s) => s.status === "pending" || s.status === "active").length;
  const succeeded = updated + relabeled + emptied + matched;
  const summaryParts = [
    updated > 0 ? `${updated} ${updated === 1 ? "slot" : "slots"} updated` : null,
    relabeled > 0 ? `${relabeled} relabeled` : null,
    emptied > 0 ? `${emptied} emptied` : null,
    matched > 0 ? `${matched} already matched` : null,
  ].filter(Boolean);
  const notes = slots.flatMap(s => s.warnings?.map(w => `Slot ${s.index + 1}: ${w}`) ?? []);
  const warning = notes.length > 1 ? `${notes[0]} +${notes.length - 1} more` : notes[0];
  const details = [
    ...failed.map((r) => `Slot ${r.index + 1}: ${r.reason}`),
    ...(notRun > 0 ? [`Stopped before ${notRun} more`] : []),
    ...(lastEquipFailure ? [lastEquipFailure] : []),
    ...(warning ? [warning] : []),
  ].join("; ");

  if (failed.length === 0 && notRun === 0 && !lastEquipFailure) {
    const allMatched = matched > 0 && matched === succeeded;
    const summary = allMatched ? `${matched} ${matched === 1 ? "slot" : "slots"} matched` : summaryParts.join(", ");
    return {
      level: warning ? "warning" : "success",
      title: allMatched ? `${setName} is already up to date` : `${setName} saved in-game`,
      description: warning ? `${summary}. ${warning}` : summary,
    };
  }
  if (succeeded > 0) {
    return {
      level: "warning",
      title: `${setName}: ${succeeded} of ${total} slots ready`,
      description: [...summaryParts, details].filter(Boolean).join(". "),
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
  const slots: SetSlotProgress[] = [
    ...set.slots.map((s) => ({
      index: s.index,
      name: loadouts.find((l) => l.id === s.loadoutId)?.loadout.name ?? `Slot ${s.index + 1}`,
      status: "pending" as const,
    })),
    ...(set.emptySlots ?? []).map((index) => ({ index, name: "Kept empty", status: "pending" as const })),
  ].sort((a, b) => a.index - b.index);
  const job: SetRunJob = {
    kind: "set-run",
    setId: set.id,
    setName: set.name,
    position: 0,
    total: slots.length,
    phase: "Checking in-game slots…",
    slots,
    stopping: false,
  };
  try {
    return (await runGearJob(job, (update) => run(request, slots, update))) === true;
  } catch (error) {
    toast.error("Stopped applying the set", error instanceof Error ? error.message : "Check your gear before trying again.");
    return false;
  }
}

const emptyTiming = {
  checkMs: 0, stageMs: 0, orderMs: 0, applyMs: 0, relabelMs: 0, restoreMs: 0, verifyMs: 0, slotReads: 0, wearReads: 0,
};

async function run(
  request: SetRunRequest,
  initialSlots: readonly SetSlotProgress[],
  update: (patch: Partial<SetRunJob>) => void,
): Promise<boolean> {
  const { set, refreshArmory, manifest, queryClient, preview } = request;
  let slots: RunSlot[] = [...initialSlots];
  const settle = (index: number, outcome: SlotOutcome) => {
    slots = slots.map((s) =>
      s.index === index ? { index: s.index, name: s.name, ...outcome } : s,
    );
    update({ slots });
  };

  let knownSockets: KnownSockets = new Map();
  const runStart = Date.now();
  const timing = { ...emptyTiming };
  const state: RunState = {};
  let attemptedWrite = false;
  dismissApplyProgress();
  update({
    stop: () => {
      state.ended ??= "stopped";
      update({ stopping: true });
    },
  });

  settleMoves(queryClient);
  const check = await checkForRun(request);
  timing.checkMs = Date.now() - runStart;
  if (check.kind === "error") {
    toast.error(`Couldn't run ${set.name}`, check.error);
    if (check.reauth) void handleSessionExpired(queryClient);
    return false;
  }
  if (check.kind === "unsure" || !previewStillHolds(preview, check)) {
    toast.warning("Check the set again", "The gear, slots or planned changes need a fresh preview.");
    return false;
  }
  if (state.ended) return false;
  const { character: initialCharacter, emptying } = check;
  // Settling stuck gear replaces these; `check` keeps what was previewed.
  let { plans, staging } = check;
  const { reserved, rotation } = staging;
  if (staging.left.length) {
    toast.warning("Stopped before saving slots", staging.left.map(describeLeft).join(". "));
    void refreshArmory();
    return false;
  }
  if (staging.moves.length) update({ phase: "Moving gear and making room…" });
  const stageStart = Date.now();
  const stopped = () => !!state.ended;
  // A move that fails is `stuck`; only a refusal of everything is an error.
  const staged = await stageSet(staging, queryClient, stopped, { keepGoing: true });
  const stageRotation = async (slot: RotationSlot, receipts?: KnownSpots) => {
    const result = await stageRotationSlot(staging, slot, queryClient, stopped, receipts);
    if (!result.error || result.reauth || state.ended || !staging.restoreWeapons?.length) return result;
    // Never continue across a missing dependency. Only optional final weapons may be left.
    const missing = slot.moves.map(m => m.item.key).filter(id => result.spots.get(id)?.characterId !== set.characterId);
    if (!missing.length || !missing.every(id => isOptionalWeapon({ plans, staging }, id))) return result;
    const why = new Map(missing.map(id => [id, result.error!]));
    ({ staging } = applyStuck({ plans, staging }, why, current.weapons ?? [], set.characterId));
    return { ...result, error: undefined };
  };
  timing.stageMs = Date.now() - stageStart;
  if (staged.error) {
    toast.warning("Stopped before saving slots", staged.error);
    void refreshArmory();
    return false;
  }
  let known: KnownSpots = staged.spots;
  const worn = () => [...known].flatMap(([id, spot]) => spot.location === "equipped" && spot.characterId === set.characterId ? [id] : []);
  if (staging.moves.length) state.equippedAt = Date.now();
  let baseArmory = check.profile.data;
  let current = withKnownSpots(baseArmory, known);
  // What couldn't come over blocks only the slots that use it.
  if (staged.stuck.size) ({ plans, staging } = applyStuck({ plans, staging }, staged.stuck, current.weapons ?? [], set.characterId));

  const rotationFor = (index: number) => rotation?.find(s => s.index === index);
  const vaulted = new Map<string, string>();
  const stageSlot = async (slot: RotationSlot) => {
    if (!slot.moves.length) return;
    update({ phase: `Moving gear for slot ${slot.index + 1}…` });
    const room = staging.room.filter(step => step.beforeSlot === slot.index);
    let receipts: KnownSpots | undefined;
    if (room.length) {
      // Refetch the profile behind peekInventory. Only positions can be newer in our
      // receipts. Never substitute an earlier lock or transfer status for this read.
      const readStart = Date.now();
      const read = await readProfileOnce(refreshArmory).finally(() => { timing.stageMs += Date.now() - readStart; });
      if (!read || read.data.incomplete || !Number.isFinite(read.mintedAt) ||
          (read.mintedAt ?? 0) < (check.profile.mintedAt ?? 0)) {
        state.ended ??= "interrupted";
        return "Couldn't refresh your inventory. Check the set again.";
      }
      if (!mintedAfterWrite(read.mintedAt, state.equippedAt, check.inventoryOffset, 1)) receipts = known;
    }
    const rotationStart = Date.now();
    const result = await stageRotation(slot, receipts)
      .finally(() => { timing.stageMs += Date.now() - rotationStart; });
    for (const { item, to } of room) {
      if (to.kind === "vault" && result.spots.get(item.key)?.location === "vault") vaulted.set(item.key, item.name);
    }
    if (result.spots.size) {
      state.equippedAt = Date.now();
      known = new Map([...known, ...result.spots]);
      current = withKnownSpots(current, result.spots);
    }
    update({ phase: undefined });
    if (result.error) state.ended ??= "interrupted";
    return result.error;
  };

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
      settle(entry.index, { status: "matched", warnings: disabledModWarnings(entry.compiled, manifest) });
    } else if (entry.kind === "relabel-only") {
      toRelabel.push(entry);
    } else {
      toApply.push(entry);
    }
  }

  for (const index of set.emptySlots ?? []) {
    if (!emptying.some((s) => s.index === index)) settle(index, { status: "matched", warnings: [] });
  }

  const orderStart = Date.now();
  const entries = toApply.map(item => ({
    item, targets: item.compiled.targets, gearIds: item.compiled.gearIds,
    resolved: item.resolved, pins: item.saved.modPlacement,
  }));
  const policy = reorderPolicy(entries, initialCharacter, {
    rotation: !!rotation, applyLast: lastRunnable?.kind === "apply", fashionUnlocks: current.fashionUnlocks,
  });
  const orderedApply = policy
    ? orderSlots(entries, initialSlotState(current, initialCharacter), policy.pinEndIndex)
    : toApply;

  timing.orderMs = Date.now() - orderStart;
  const workTotal = toRelabel.length + orderedApply.length;
  update({ total: Math.max(workTotal + emptying.length, 1), position: 0, phase: undefined });
  const actionGap = createLoadoutActionGap();
  let stepPos = 0;
  let lastEquipFailure: string | undefined;
  let verified = false;
  const started = Date.now();

  // Hold the character as settling while this run mutates slots so "Save as set" and
  // slot copying stay locked until the end-of-run re-read confirms with Bungie.
  const releaseSettling = workTotal > 0 ? holdSlotsSettling(set.characterId) : undefined;

  try {
    // Phase 1: fast relabel-only updates (1 PATCH each, no gear or mod changes).
    for (const { index, identifiers, compiled } of toRelabel) {
      if (state.ended) break;
      stepPos++;
      settle(index, { status: "active" });
      update({ position: stepPos, phase: `Relabeling slot ${index + 1}…` });
      await actionGap.wait();
      if (state.ended) {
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
        settle(index, { status: "relabeled", warnings: disabledModWarnings(compiled, manifest) });
      } else {
        settle(index, { status: "failed", reason: relabel.error });
        state.ended ??= endsRun(relabel);
        if (state.ended) break;
      }
    }

    timing.relabelMs = Date.now() - started;

    // Phase 2: full equip + plug + snapshot for slots that need gear/mod changes.
    for (const [i, { index, saved, identifiers, compiled }] of orderedApply.entries()) {
      if (state.ended) break;
      stepPos++;
      settle(index, { status: "active" });
      update({ position: stepPos, phase: undefined });
      const rotationSlot = rotationFor(index);
      if (rotationSlot) {
        const error = await stageSlot(rotationSlot);
        if (state.ended) {
          settle(index, error && state.ended === "interrupted" ? { status: "failed", reason: error } : { status: "pending" });
          break;
        }
      }
      const character = current.characters.find((c) => c.id === set.characterId);
      if (!character) {
        state.ended = "interrupted";
        settle(index, { status: "failed", reason: "Could not find the character" });
        break;
      }
      const pieceMap = new Map(current.pieces.map((p) => [p.instanceId, p]));
      const weaponMap = new Map((current.weapons ?? []).map((w) => [w.instanceId, w]));
      const resolved = resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap);

      const choice = { loadoutIndex: index, ...identifiers };
      attemptedWrite = true;
      recordSlotWrite(set.characterId);
      const applyStart = Date.now();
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
        policy: setSlotPolicy(rotationSlot?.gearIds ?? reserved, worn()),
        stagedGear: rotationSlot?.gearIds,
        snapshot: choice,
        known: knownSockets,
      });
      state.equippedAt = Date.now();
      timing.applyMs += state.equippedAt - applyStart;
      recordSlotWrite(set.characterId);
      if (outcome) {
        known = spotsAfterApply(known, current, outcome.equip, set.characterId);
        knownSockets = socketsAfterApply(knownSockets, outcome.items);
      }
      if (outcome?.cancelled) {
        settle(index, { status: "pending" });
        state.ended = "cancelled";
        break;
      }
      if (outcome?.unknown || !outcome) {
        state.ended = "interrupted";
        // Bungie's own words when it answered, if only with trouble.
        const trouble = [...(outcome?.equip ?? []), ...(outcome?.plugs ?? [])].find(r => r.unknown && r.code !== undefined);
        settle(index, { status: "failed", reason: trouble?.message ?? `${saved.loadout.name} lost connection while applying` });
        break;
      }
      if (outcome?.cancelRequested) {
        // Cancel was pressed after SnapshotLoadout had already started: finish recording
        // this slot, then stop before touching the next one.
        state.ended = "stopped";
        update({ stopping: true });
      }
      let cleanSlot = false;
      const missingEquip = rotationSlot?.gearIds.some(id => !outcome.equip.some(r => r.itemInstanceId === id && r.ok));
      if (!fullyApplied(outcome) || missingEquip) {
        // What ends the run is the reason to show. Otherwise Bungie's own comes before the
        // final check's, which a refused mod also fails.
        const failures = [...outcome.equip, ...outcome.plugs].filter(r => !r.ok);
        const ending = failures.find(endsRun);
        const error = (ending ?? failures[0])?.message ?? outcome.verificationError;
        settle(index, { status: "failed", reason: error ?? `${saved.loadout.name} didn't fully apply` });
        if (ending) {
          state.ended ??= "interrupted";
          break;
        }
      } else {
        // A set never starts a separate snapshot after the stream. A missing
        // receipt may mean cancellation, failed verification or a spent budget.
        const snapshot = outcome.snapshot ?? { ok: false as const, error: "Snapshot was not confirmed", reauth: false };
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
          settle(index, { status: "updated", warnings: disabledModWarnings(
            { ...compiled, plan: outcome.plan }, manifest, outcome.items,
          ) });
          cleanSlot = true;
        } else {
          settle(index, { status: "failed", reason: snapshot.error });
          const ended = endsRun(snapshot);
          if (ended) {
            state.ended = ended;
            break;
          }
        }
      }

      const last = i === orderedApply.length - 1;
      // Every later displacement assumes all previous snapshots succeeded.
      if (!cleanSlot && rotation) {
        state.ended ??= "interrupted";
        break;
      }
      if (!cleanSlot) {
        if (!last && !state.ended) {
          const fresh = await freshArmory(refreshArmory, 0, current);
          if (!fresh.incomplete && fresh.characters.some(c => c.id === set.characterId)) baseArmory = fresh;
        }
        // Bungie's own answers still hold when the slot reported where it left its items;
        // the profile just read can lag them. A slot that ended without saying (an error
        // mid-stream) may have changed any of them, so none are trusted.
        knownSockets = outcome?.items ? confirmedSockets(knownSockets) : new Map();
        current = withKnownSockets(withKnownSpots(baseArmory, known), knownSockets, manifest);
      }
    }

    const finalStage = lastRunnable && rotationFor(lastRunnable.index);
    if (!state.ended && lastRunnable && lastRunnable.kind !== "apply") {
      if (finalStage) lastEquipFailure = await stageSlot(finalStage);
      const { restoreWeapons } = staging;
      // Use the same weapons for the guarded fallback and final wear check. Leave
      // the player's saved build and the original slot comparison untouched.
      if (restoreWeapons?.length) {
        const { saved } = lastRunnable;
        const equipped = [...saved.loadout.equipped, ...restoreWeapons];
        lastRunnable = { ...lastRunnable, saved: { ...saved, loadout: { ...saved.loadout, equipped } } };
      }
    }
    const result = await finishSet({
      state, timing, last: lastRunnable, check: { ...check, plans, staging }, current, slots, manifest, queryClient, refreshArmory, update,
      attemptedWrite, started, actionGap, policy: setSlotPolicy(finalStage?.gearIds ?? reserved, worn()), knownSockets,
      stagedGear: finalStage?.gearIds,
    });
    verified = result.verified;
    lastEquipFailure ??= result.lastEquipFailure;
    for (const { index, reason } of result.differences) settle(index, { status: "failed", reason });

    // The run can take minutes, so delete only what was confirmed and is still there.
    let now: SlotsRead | undefined;
    if (!state.ended && emptying.length > 0) {
      now = await fetchInGameLoadouts(set.characterId).catch(() => undefined);
      // An older copy can still show the confirmed loadout after it was replaced.
      if (now && !(now.mintedAt! >= check.inGame.mintedAt! && isReadNewerThanWrite(set.characterId, now))) now = undefined;
      await actionGap.wait();
    }
    if (!state.ended && emptying.length > 0) {
      const doomed = emptying.filter((slot) => {
        const held = now?.slots.find((s) => s.index === slot.index);
        if (held && JSON.stringify(held) === JSON.stringify(slot)) return true;
        settle(slot.index, held?.empty ? { status: "matched", warnings: [] }
          : { status: "failed", reason: held ? "Its loadout changed, so it wasn't deleted" : "Couldn't confirm what's in it, so it wasn't deleted" });
        return false;
      });
      const next = (done: number) => {
        const slot = doomed[done];
        if (!slot) return;
        settle(slot.index, { status: "active" });
        update({ position: workTotal + done + 1, total: workTotal + doomed.length, phase: `Emptying slot ${slot.index + 1}…`, stop: undefined });
      };
      next(0);
      if (doomed.length) attemptedWrite = true;
      const { failure } = !doomed.length ? {} : await clearInGameSlots({
        characterId: set.characterId,
        indexes: doomed.map((s) => s.index),
        queryClient,
        onProgress: (done) => {
          settle(doomed[done - 1].index, { status: "emptied" });
          next(done);
        },
      });
      if (failure) settle(failure.index, { status: "failed", reason: failure.error });
      // clearInGameSlots has already signed out.
      if (failure?.reauth) state.ended = "signed-out";
    }
  } finally {
    releaseSettling?.();
    // Browser-only aggregate. No player, item, set or slot identifiers.
    console.info(`[activity-set-apply] ${JSON.stringify({
      ms: Date.now() - runStart, slots: slots.length, rotation: !!rotation,
      updated: slots.filter(s => s.status === "updated").length,
      matched: slots.filter(s => s.status === "matched").length,
      relabeled: slots.filter(s => s.status === "relabeled").length,
      emptied: slots.filter(s => s.status === "emptied").length,
      ...timing,
    })}`);
    if (state.ended !== "signed-out" && state.equippedAt !== undefined && !verified) void refreshArmory();
  }

  if (state.ended === "signed-out") return attemptedWrite;
  const summary = summarizeRun(set.name, slots, lastEquipFailure ?? staging.warning);
  const inVault = [...vaulted].flatMap(([id, name]) => known.get(id)?.location === "vault" ? [name] : []);
  if (inVault.length) {
    summary.description = [summary.description, `Sent to vault: ${inVault.join(", ")}`].filter(Boolean).join(". ");
  }
  toast[summary.level](summary.title, summary.description);
  return attemptedWrite;
}

interface RunState {
  ended?: "stopped" | "cancelled" | "signed-out" | "interrupted";
  /** Browser time at the last gear action's receipt, independent of later reads. */
  equippedAt?: number;
}

/** How a failed write ends the run, or undefined to go on to the next slot. */
function endsRun(r: { reauth?: boolean; unknown?: boolean; blocked?: boolean }): RunState["ended"] {
  if (r.unknown || r.blocked) return "interrupted";
  if (r.reauth) return "signed-out";
}

interface FinishRequest extends Pick<SetRunRequest, "queryClient" | "manifest" | "refreshArmory"> {
  state: RunState;
  timing: typeof emptyTiming;
  last?: RunnableSlot;
  check: Extract<SetCheck, { kind: "checked" }>;
  current: Armory;
  slots: SetSlotProgress[];
  update: (patch: Partial<SetRunJob>) => void;
  attemptedWrite: boolean;
  started: number;
  actionGap: ReturnType<typeof createLoadoutActionGap>;
  policy: ReturnType<typeof setSlotPolicy>;
  stagedGear?: readonly string[];
  knownSockets: KnownSockets;
}

/** Restore a skipped last slot without taking another snapshot. */
async function restoreLast(
  { state, current, check, update, actionGap, queryClient, manifest, policy, knownSockets, stagedGear }: FinishRequest,
  last: RunnableSlot,
) {
  const characterId = check.character.id;
  if (state.equippedAt === undefined && wearing(last, current, characterId, manifest)) return;
  const pieces = new Map(current.pieces.map(p => [p.instanceId, p]));
  const weapons = new Map(current.weapons?.map(w => [w.instanceId, w]));
  if (!check.staging.warning && !offCharacterItem(last.slot, characterId, pieces, weapons) && safeWholeSlot(last, current, characterId)) {
    update({ phase: `Equipping slot ${last.index + 1}…` });
    await actionGap.wait();
    if (state.ended) return;
    if (!check.emptying.length) update({ stop: undefined });
    const equipped = await equipInGameSlot(characterId, last.index);
    actionGap.mark();
    if (equipped.ok) state.equippedAt = Date.now();
    else if (equipped.reauth) {
      state.ended = "signed-out";
      void handleSessionExpired(queryClient);
    } else {
      state.ended ??= endsRun(equipped);
      return `Couldn't equip slot ${last.index + 1}: ${equipped.error}`;
    }
    return;
  }
  const character = current.characters.find(c => c.id === characterId);
  if (!character) return "Could not find the character";
  update({ phase: undefined });
  const outcome = await applySavedLoadout({
    saved: last.saved, resolved: resolveLoadout(last.saved.loadout, pieces, manifest, weapons), character,
    armory: current.pieces, weapons: current.weapons, fashionUnlocks: current.fashionUnlocks,
    manifest, queryClient, quiet: true, policy, known: knownSockets, stagedGear,
  });
  state.equippedAt = Date.now();
  if (!outcome || outcome.unknown) state.ended ??= "interrupted";
  else if (outcome.cancelled || outcome.cancelRequested) state.ended ??= "stopped";
  else state.ended ??= [...outcome.equip, ...outcome.plugs].filter(r => !r.ok).map(endsRun).find(Boolean);
  if (!outcome || outcome.unknown || outcome.cancelled || !fullyApplied(outcome)) {
    return `Couldn't equip slot ${last.index + 1}`;
  }
}

async function finishSet(request: FinishRequest) {
  const { state, timing, last, check, slots, attemptedWrite, update, queryClient, manifest, started, refreshArmory } = request;
  let lastEquipFailure: string | undefined;
  if (!state.ended && last && last.kind !== "apply") {
    const before = Date.now();
    lastEquipFailure = await restoreLast(request, last).finally(() => { timing.restoreMs = Date.now() - before; });
  }
  if (state.ended && last && !slots.some(s => s.index === last.index && s.status === "updated")) {
    lastEquipFailure ??= "Stopped before confirming the final loadout";
  }
  if (state.ended === "signed-out" || (!attemptedWrite && state.equippedAt === undefined)) {
    return { lastEquipFailure, verified: false, differences: [] };
  }
  // Stop still works while there are slots left to empty.
  update({ phase: "Verifying with Bungie…", ...(!check.emptying.length && { stop: undefined }) });
  const expected = check.plans.filter((p): p is RunnableSlot => p.kind !== "blocked" &&
    slots.some(s => s.index === p.index && (s.status === "updated" || s.status === "relabeled")));
  const final = !state.ended && !lastEquipFailure && state.equippedAt !== undefined && last
    ? { plan: last, inGame: check.inGame, equippedAt: state.equippedAt, profileMint: check.profile.mintedAt }
    : undefined;
  const verifyStart = Date.now();
  const report = await verifySet(queryClient, check.character.id, expected, check.profile.data, manifest, started, refreshArmory, final)
    .finally(() => { timing.verifyMs = Date.now() - verifyStart; });
  timing.slotReads = report.slotReads;
  timing.wearReads = report.wearReads;
  if (!report.worn) lastEquipFailure = "Couldn't confirm the final loadout on your character";
  return { lastEquipFailure, verified: !!final, differences: report.differences };
}
