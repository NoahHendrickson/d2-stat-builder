"use client";

// Checking an activity set against the game: re-read the profile and the character's
// in-game slots from Bungie, then plan every slot from those reads. Running a set starts
// with this, and the Apply dialog shows its result, so both judge a slot the same way.
import type { QueryClient } from "@tanstack/react-query";
import { planSetStaging, type SetStaging } from "./set-staging";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { sleep } from "@/lib/sleep";
import { readProfileOnce, rereadProfileResult, type ProfileRead } from "@/lib/armory/fresh-armory";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { slotLabelsInSet, type InGameLoadoutSlot } from "@/lib/bungie/ingame-loadouts";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "./activity-sets";
import {
  clockOffsetFor, fetchInGameLoadouts, InGameLoadoutsError, isProfileFreshForSkip,
  isSlotsFreshForSkip, newerVerifiedSlots, type SlotsRead,
} from "./ingame-save";
import { planSetSlots, type SetSlotPlan } from "./slot-match";
import { describeLeft } from "./gear-move-plan";
import { slotWeapons } from "./set-rotation";
import type { LoadoutWeapon } from "../armory/weapons";
import { gearRevision } from "./gear-job";
import type { SavedLoadout } from "./types";

// Expire the dialog decision independently of when Bungie last rebuilt the profile.
const PREVIEW_REUSE_MS = 15_000;
// A newer secondary component can accompany older inventory in the shared profile.
const acceptedInventoryMint = new Map<string, number>();

function assignedSlotView(set: ActivitySet, inGame: SlotsRead) {
  return set.slots.map(({ index, labels }) => {
    const slot = inGame.slots.find(item => item.index === index);
    return { slot, labels: slot && slotLabelsInSet(slot, labels, inGame.identifiers) };
  });
}

function fingerprint(set: ActivitySet, loadouts: readonly SavedLoadout[], inGame: SlotsRead) {
  const view = assignedSlotView(set, inGame);
  return JSON.stringify([set, set.slots.map((s, i) => [loadouts.find(l => l.id === s.loadoutId), view[i].labels])]);
}

function assignedSlotsAgree(set: ActivitySet, page: SlotsRead, first: SlotsRead, retry: SlotsRead) {
  const view = assignedSlotView(set, page);
  if (view.some(({ slot, labels }) => !slot || !labels)) return false;
  const expected = JSON.stringify(view);
  return [first, retry].every(reply => JSON.stringify(assignedSlotView(set, reply)) === expected);
}

/** What applying the set deletes: the loadouts in slots it keeps empty. */
function slotsToEmpty({ emptySlots = [] }: ActivitySet, inGame: SlotsRead) {
  return inGame.slots.filter(slot => !slot.empty && emptySlots.includes(slot.index));
}

function inventoryFresh(characterId: string, profile: ProfileRead | undefined, offset: number) {
  return !!profile && !profile.data.incomplete && profile.mintedAt !== undefined
    && profile.mintedAt >= (acceptedInventoryMint.get(characterId) ?? -Infinity)
    && isProfileFreshForSkip(characterId, profile, offset);
}

function judge({ set, queryClient }: CheckRequest, reply: SlotsRead, profile: ProfileRead | undefined, first?: SlotsRead) {
  const { characterId } = set;
  const page = first && newerVerifiedSlots(queryClient, characterId, first, reply);
  const slots = page && first && assignedSlotsAgree(set, page, first, reply) ? page : reply;
  const inventoryOffset = clockOffsetFor(reply);
  const fresh = {
    slots: isSlotsFreshForSkip(characterId, slots),
    inventory: inventoryFresh(characterId, profile, inventoryOffset),
  };
  return { slots, profile, inventoryOffset, fresh };
}

export function reusableCheck(check: SetCheck | undefined, set: ActivitySet, loadouts: readonly SavedLoadout[],
  manifest: Manifest, armory: Armory): check is Checked {
  if (check?.kind !== "checked" || check.forced || check.profile.data !== armory) return false;
  return check.revision === gearRevision() && check.manifest === manifest &&
    check.fingerprint === fingerprint(set, loadouts, check.inGame) && Date.now() - check.startedAt <= PREVIEW_REUSE_MS &&
    inventoryFresh(set.characterId, check.profile, check.inventoryOffset) && isSlotsFreshForSkip(set.characterId, check.inGame);
}

interface Checked {
  kind: "checked";
  plans: SetSlotPlan[];
  staging: SetStaging;
  resave?: StagedPlans;
  forced: boolean;
  inGame: SlotsRead;
  emptying: InGameLoadoutSlot[];
  startedAt: number;
  revision: number;
  fingerprint: string;
  manifest: Manifest;
  profile: ProfileRead;
  /** The inventory was verified against the dialog response, even when the page supplied the slots. */
  inventoryOffset: number;
  character: ArmoryCharacter;
}

export type SetCheck =
  | { kind: "error"; error: string; reauth: boolean }
  | { kind: "unsure"; reason: "slots" | "inventory"; inGame: SlotsRead; emptying: InGameLoadoutSlot[]; fingerprint: string;
      room: SetStaging["room"]; rotation?: SetStaging["rotation"]; left?: SetStaging["left"] }
  | Checked;

/** A run can reuse an unchanged preview. Otherwise both reads and staging are refreshed. */
export async function checkForRun(
  request: CheckRequest & { armory: Armory; preview?: SetCheck; forceAll: boolean },
): Promise<SetCheck> {
  const { preview, set, loadouts, manifest, armory, forceAll } = request;
  if (!reusableCheck(preview, set, loadouts, manifest, armory)) {
    // Only confirmation of the Unsure preview authorizes fallback on stale reads.
    if (preview?.kind === "unsure") return withCheckDeadline(checkActivitySet(request, "update-unsure"));
    return withCheckDeadline(checkActivitySet(request, forceAll ? "resave" : "compare"));
  }
  const check = forceAll ? { ...preview, forced: true, plans: preview.resave?.plans ?? forceApply(preview.plans) } : preview;
  // The inventory queue may have settled since the preview, even with no new gear job.
  return { ...check, ...stagePlans(check.plans, set.characterId, request.queryClient, armory.weapons) };
}

interface CheckRequest {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  queryClient: QueryClient;
}

/** Give Bungie's cache one chance to catch up, without refetching the current half. */
async function readForComparison(request: CheckRequest, retry: boolean) {
  const { set: { characterId }, refreshArmory } = request;
  const [slots, profile] = await Promise.all([fetchInGameLoadouts(characterId), rereadProfileResult(refreshArmory, 0)]);
  const initial = judge(request, slots, profile);
  const { fresh } = initial;
  if (!retry || !profile || profile.data.incomplete || (fresh.slots && fresh.inventory)) return initial;

  await sleep(1000);
  const [nextSlots, nextProfile] = await Promise.all([
    fresh.slots ? slots : fetchInGameLoadouts(characterId),
    fresh.inventory ? profile : readProfileOnce(refreshArmory),
  ]);
  return judge(request, nextSlots, nextProfile, fresh.slots ? undefined : slots);
}

export async function checkActivitySet(
  request: CheckRequest,
  mode: "compare" | "resave" | "update-unsure" = "compare",
): Promise<SetCheck> {
  const { set, loadouts, manifest, queryClient } = request;
  const startedAt = Date.now();
  const revision = gearRevision();
  let reads;
  try {
    reads = await readForComparison(request, mode !== "update-unsure");
  } catch (err) {
    return {
      kind: "error",
      error: err instanceof Error ? err.message : "Couldn't load your in-game loadouts",
      reauth: err instanceof InGameLoadoutsError && err.reauth,
    };
  }
  const { slots: inGame, profile: read, fresh } = reads;
  const input = { inGame, emptying: slotsToEmpty(set, inGame), fingerprint: fingerprint(set, loadouts, inGame) };
  if (!read || read.data.incomplete) {
    // Apply can retry a missing profile, but cannot resolve gear without one.
    if (mode === "update-unsure") return { kind: "error", error: "Couldn't load your full inventory from Bungie", reauth: false };
    return { kind: "unsure", reason: "inventory", ...input, room: [] };
  }
  const armory = read.data;
  const character = armory.characters.find((c) => c.id === set.characterId);
  if (!character) {
    return { kind: "error", error: "Its character is no longer on your account", reauth: false };
  }
  // Keep the latest confirmed inventory even when the slots are still catching up.
  if (fresh.inventory && read.mintedAt !== undefined) acceptedInventoryMint.set(set.characterId, read.mintedAt);
  const current = fresh.inventory && fresh.slots && revision === gearRevision();
  const forceAll = mode !== "compare" || !current;
  const slots = planSetSlots({ set, loadouts, inGame, armory, character, manifest, forceAll });
  const { plans, staging } = stagePlans(slots, set.characterId, queryClient, armory.weapons);
  if (!current && mode !== "update-unsure") {
    // A stale read can warn about space, but can't settle the decision.
    return { kind: "unsure", reason: fresh.inventory ? "slots" : "inventory", ...input,
      room: staging.room, rotation: staging.rotation, left: staging.left };
  }
  const resave = !forceAll && (plans !== slots || staging.rotation || staging.left.length || staging.restoreWeapons?.length || staging.warning) &&
    slots.some(p => p.kind === "exact" || p.kind === "relabel-only")
    ? stagePlans(forceApply(slots), set.characterId, queryClient, armory.weapons) : undefined;
  return { kind: "checked", ...input, startedAt, revision, manifest, staging, resave, plans, forced: forceAll,
    profile: read, inventoryOffset: reads.inventoryOffset, character };
}

export interface StagedPlans {
  plans: SetSlotPlan[];
  staging: SetStaging;
}

/** Stage the set's gear. An item that can't be brought over blocks only the slots that use it, and the rest are staged again. */
function stagePlans(
  plans: SetSlotPlan[], characterId: string, queryClient: QueryClient, weapons: Armory["weapons"],
): StagedPlans {
  const staging = planSetStaging(plans, characterId, queryClient, weapons);
  const gear = slotGear(plans);
  const reasons = new Map(staging.left.flatMap(({ instanceId, reason }) => {
    const item = instanceId ? gear.get(instanceId) : undefined;
    return item ? [[item.instanceId, describeLeft({ name: item.name, reason })] as const] : [];
  }));
  const rest = blockSlotsUsing(plans, reasons);
  return rest !== plans ? stagePlans(rest, characterId, queryClient, weapons) : { plans, staging };
}

type SlotGear = Exclude<SetSlotPlan, { kind: "blocked" }>["gear"][number];

/** The runnable slots' gear by instance id. */
function slotGear(plans: readonly SetSlotPlan[]): Map<string, SlotGear> {
  return new Map(plans.flatMap(p => p.kind === "blocked" ? [] : p.gear.map(i => [i.instanceId, i] as const)));
}

/** Block each runnable slot that uses an item in `reasons`, giving its reason. The same array when nothing changes. */
function blockSlotsUsing(plans: SetSlotPlan[], reasons: ReadonlyMap<string, string>): SetSlotPlan[] {
  const rest = plans.map((plan): SetSlotPlan => {
    if (plan.kind === "blocked") return plan;
    const reason = plan.gear.map(i => reasons.get(i.instanceId)).find(r => r !== undefined);
    return reason === undefined ? plan : { kind: "blocked", index: plan.index, name: plan.saved.loadout.name, reason };
  });
  return rest.some((plan, i) => plan !== plans[i]) ? rest : plans;
}

/** A weapon only the final slot's restore wants, which no runnable slot uses. */
export function isOptionalWeapon({ plans, staging }: StagedPlans, id: string): boolean {
  return !!staging.restoreWeapons?.some(w => w.id === id) && !slotGear(plans).has(id);
}

type RunnableSlot = Exclude<SetSlotPlan, { kind: "blocked" }>;
const lastRunnable = (plans: readonly SetSlotPlan[]) => plans.findLast((p): p is RunnableSlot => p.kind !== "blocked");
const OPTIONAL_WEAPONS = "Couldn't move optional weapons for the final slot.";

/**
 * Settle gear that couldn't be brought over (id → why): it blocks only the slots that use
 * it. When that leaves a different slot last, the inherited weapons and their warning
 * belonged to the old one: the new final slot keeps its own that are already on
 * `characterId` (going by `weapons`, where they are now). Otherwise an optional final
 * weapon that's stuck is left out, with a warning.
 */
export function applyStuck(
  staged: StagedPlans, stuck: ReadonlyMap<string, string>, weapons: readonly LoadoutWeapon[], characterId: string,
): StagedPlans {
  const gear = slotGear(staged.plans);
  const plans = blockSlotsUsing(staged.plans, new Map([...stuck].flatMap(([id, reason]) => {
    const item = gear.get(id);
    return item ? [[id, describeLeft({ name: item.name, reason })] as const] : [];
  })));
  const final = lastRunnable(plans);
  if (final !== lastRunnable(staged.plans)) {
    const restore = final ? slotWeapons(final, weapons, { id: characterId, classType: final.saved.loadout.classType }) : undefined;
    const inherited = restore && !restore.swap.blocked ? restore.inherited : [];
    const here = inherited.filter(({ id }) => weapons.find(w => w.instanceId === id)?.characterId === characterId);
    const away = (restore?.inherited.length ?? 0) > here.length;
    return { plans, staging: { ...staged.staging, restoreWeapons: here,
      warning: away ? `${OPTIONAL_WEAPONS} They aren't on this character.` : undefined } };
  }
  const optional = [...stuck].filter(([id]) => isOptionalWeapon({ plans, staging: staged.staging }, id));
  if (!optional.length) return { plans, staging: staged.staging };
  const why = [...new Set(optional.map(([, reason]) => reason))].join(". ");
  return { plans, staging: { ...staged.staging,
    restoreWeapons: staged.staging.restoreWeapons?.filter(w => !optional.some(([id]) => id === w.id)),
    warning: `${OPTIONAL_WEAPONS} ${why}` } };
}

function forceApply(plans: SetSlotPlan[]): SetSlotPlan[] {
  return plans.map(plan => plan.kind === "blocked" ? plan : { ...plan, kind: "apply", differences: [] });
}

const work = { exact: 1, "relabel-only": 2, apply: 3 };
function moveSignature({ rotation, room, restoreWeapons }: Pick<SetStaging, "rotation" | "room" | "restoreWeapons">) {
  const steps = (moves: SetStaging["room"]) => moves.map(({ item, place, to, replaces }) => [item.key, place, to, replaces?.key]);
  return JSON.stringify([steps(room), restoreWeapons ?? [], rotation?.map(({ index, gearIds, moves }) =>
    [index, gearIds, moves.map(m => steps(m.steps))])]);
}

/** A recheck can narrow the work. Extra writes or different displacements need a new preview. */
export function previewStillHolds(preview: SetCheck | undefined, check: Checked): boolean {
  if (!preview) return !check.staging.rotation && !check.emptying.length;
  if (preview.kind === "error") return false;
  // Only the loadouts the preview named may be deleted.
  const shownEmptying = preview.emptying.map(slot => JSON.stringify(slot));
  if (!check.emptying.every(slot => shownEmptying.includes(JSON.stringify(slot)))) return false;
  if (preview.kind === "unsure") {
    return moveSignature(check.staging) === moveSignature(preview) && check.forced && preview.fingerprint === check.fingerprint;
  }
  const shown = check.forced && preview.resave ? preview.resave : preview;
  if (moveSignature(check.staging) !== moveSignature(shown.staging)) return false;
  if (preview.forced && !check.forced) return false;
  return check.plans.every(plan => {
    if (plan.kind === "blocked") return true;
    const old = shown.plans.find(p => p.index === plan.index);
    return old && old.kind !== "blocked" && (check.forced || work[plan.kind] <= work[old.kind])
      && JSON.stringify(old.saved) === JSON.stringify(plan.saved)
      && JSON.stringify(old.identifiers) === JSON.stringify(plan.identifiers);
  });
}

/** Where the Apply dialog's check stands. */
export interface SetCheckState {
  /** A check is running. */
  checking: boolean;
  /** The running or last check came from Check again. */
  again: boolean;
  result?: SetCheck;
  /** The check threw. */
  failed: boolean;
}

/**
 * What the Apply dialog shows for its check (see RunConfirmDialog). `checkAgain` offers
 * Check again: after an older copy of the slots or a failed read, reading again in a few
 * seconds can still work. It stays, disabled, while that re-check runs.
 */
export type SetCheckView = { checkAgain: boolean; applyBlocker?: string } & (
  | { kind: "idle" }
  | { kind: "checking" }
  | SetCheck
);

export function setCheckView({ checking, again, result, failed }: SetCheckState, forceAll = false): SetCheckView {
  if (checking) return { kind: "checking", checkAgain: again };
  if (!result) {
    return failed
      ? { kind: "error", error: "Couldn't check with Bungie", reauth: false, checkAgain: true }
      : { kind: "idle", checkAgain: false };
  }
  if (result.kind === "unsure" && result.left?.length) {
    return { ...result, checkAgain: true, applyBlocker: result.left.map(describeLeft).join("\n") };
  }
  if (result.kind === "checked") {
    if (forceAll && result.resave) result = { ...result, ...result.resave };
    const { left } = result.staging;
    if (left.length) return { ...result, checkAgain: true, applyBlocker: left.map(describeLeft).join("\n") };
    if (!result.plans.some(p => p.kind !== "blocked")) {
      return { ...result, checkAgain: false, applyBlocker: "No slots can be applied." };
    }
  }
  const checkAgain = result.kind === "unsure" || (result.kind === "error" && !result.reauth);
  return { ...result, checkAgain };
}

/** How long the Apply dialog waits for a check before offering Check again. */
export const SET_CHECK_DEADLINE_MS = 30_000;

/** `check`, or an error once `ms` pass without an answer (neither read has a timeout). */
export function withCheckDeadline(check: Promise<SetCheck>, ms = SET_CHECK_DEADLINE_MS): Promise<SetCheck> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SetCheck>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "error", error: "Bungie didn't answer in time", reauth: false }), ms);
  });
  return Promise.race([check, late]).finally(() => clearTimeout(timer));
}
