"use client";

// Checking an activity set against the game: re-read the profile and the character's
// in-game slots from Bungie, then plan every slot from those reads. Running a set starts
// with this, and the Apply dialog shows its result, so both judge a slot the same way.
import { hashKey, type QueryClient } from "@tanstack/react-query";
import { planSetStaging, type SetStaging } from "./set-staging";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { sleep } from "@/lib/sleep";
import { readProfileOnce, rereadProfileResult, type ProfileRead } from "@/lib/armory/fresh-armory";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { slotLabelsInSet } from "@/lib/bungie/ingame-loadouts";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "./activity-sets";
import {
  clockOffsetFor, fetchInGameLoadouts, InGameLoadoutsError, isProfileFreshForSkip,
  isSlotsFreshForSkip, newerVerifiedSlots, type SlotsRead,
} from "./ingame-save";
import { planSetSlots, type SetSlotPlan } from "./slot-match";
import { gearRevision } from "./gear-job";
import type { SavedLoadout } from "./types";

// Expire the dialog decision independently of when Bungie last rebuilt the profile.
const PREVIEW_REUSE_MS = 15_000;
// A newer secondary component can accompany older inventory in the shared profile.
const acceptedInventoryMint = new Map<string, number>();

function fingerprint(set: ActivitySet, loadouts: readonly SavedLoadout[], inGame: SlotsRead) {
  return JSON.stringify([set, set.slots.map(s => {
    const slot = inGame.slots.find(item => item.index === s.index);
    return [loadouts.find(l => l.id === s.loadoutId), slot && slotLabelsInSet(slot, s.labels, inGame.identifiers)];
  })]);
}

function judge(characterId: string, slots: SlotsRead, profile: ProfileRead | undefined) {
  return {
    slots: isSlotsFreshForSkip(characterId, slots),
    inventory: !!profile && !profile.data.incomplete && profile.mintedAt !== undefined
      && profile.mintedAt >= (acceptedInventoryMint.get(characterId) ?? -Infinity)
      && isProfileFreshForSkip(characterId, profile, clockOffsetFor(slots)),
  };
}

export function reusableCheck(check: SetCheck | undefined, set: ActivitySet, loadouts: readonly SavedLoadout[],
  manifest: Manifest, armory: Armory): check is Checked {
  if (check?.kind !== "checked" || check.forced || check.profile.data !== armory) return false;
  const fresh = judge(set.characterId, check.inGame, check.profile);
  return check.revision === gearRevision() && check.manifest === manifest &&
    check.fingerprint === fingerprint(set, loadouts, check.inGame) && Date.now() - check.startedAt <= PREVIEW_REUSE_MS &&
    fresh.inventory && fresh.slots;
}

interface Checked {
  kind: "checked";
  plans: SetSlotPlan[];
  staging: SetStaging;
  forced: boolean;
  inGame: SlotsRead;
  startedAt: number;
  revision: number;
  fingerprint: string;
  manifest: Manifest;
  profile: ProfileRead;
  character: ArmoryCharacter;
}

export type SetCheck =
  | { kind: "error"; error: string; reauth: boolean }
  | { kind: "unsure"; reason: "slots" | "inventory"; inGame: SlotsRead; fingerprint: string; room: SetStaging["room"] }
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
  const check = forceAll ? forceApply(preview) : preview;
  // The inventory queue may have settled since the preview, even with no new gear job.
  return { ...check, staging: planSetStaging(check.plans, set.characterId, request.queryClient) };
}

interface CheckRequest {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  queryClient: QueryClient;
}

/** Compare saved contents and the labels Apply would use, ignoring unrelated slots. */
function assignedSlotsAgree(set: ActivitySet, page: SlotsRead, reply: SlotsRead) {
  return set.slots.every(({ index, labels }) => {
    const a = page.slots.find(slot => slot.index === index);
    const b = reply.slots.find(slot => slot.index === index);
    if (!a || !b) return false;
    const pageLabels = slotLabelsInSet(a, labels, page.identifiers);
    const replyLabels = slotLabelsInSet(b, labels, reply.identifiers);
    return !!pageLabels && !!replyLabels && hashKey([a, pageLabels]) === hashKey([b, replyLabels]);
  });
}

/** Give Bungie's cache one chance to catch up, without refetching the current half. */
async function readForComparison(set: ActivitySet, queryClient: QueryClient, refresh: CheckRequest["refreshArmory"], retry: boolean) {
  const { characterId } = set;
  const [slots, profile] = await Promise.all([fetchInGameLoadouts(characterId), rereadProfileResult(refresh, 0)]);
  // A response can be only seconds old and still predate the last set or a newer read.
  const fresh = judge(characterId, slots, profile);
  if (!retry || !profile || profile.data.incomplete || (fresh.slots && fresh.inventory)) return { slots, profile, fresh };

  await sleep(1000);
  const [nextSlots, nextProfile] = await Promise.all([
    fresh.slots ? slots : fetchInGameLoadouts(characterId),
    fresh.inventory ? profile : readProfileOnce(refresh),
  ]);
  // Keep the retry's clock offset for inventory, even if the page supplies the slots.
  const verdict = judge(characterId, nextSlots, nextProfile);
  const page = !fresh.slots && !verdict.slots && newerVerifiedSlots(queryClient, characterId, slots, nextSlots);
  if (page && assignedSlotsAgree(set, page, slots) && assignedSlotsAgree(set, page, nextSlots)) {
    return { slots: page, profile: nextProfile, fresh: { ...verdict, slots: true } };
  }
  return { slots: nextSlots, profile: nextProfile, fresh: verdict };
}

export async function checkActivitySet(
  { set, loadouts, refreshArmory, manifest, queryClient }: CheckRequest,
  mode: "compare" | "resave" | "update-unsure" = "compare",
): Promise<SetCheck> {
  const startedAt = Date.now();
  const revision = gearRevision();
  let reads;
  try {
    reads = await readForComparison(set, queryClient, refreshArmory, mode !== "update-unsure");
  } catch (err) {
    return {
      kind: "error",
      error: err instanceof Error ? err.message : "Couldn't load your in-game loadouts",
      reauth: err instanceof InGameLoadoutsError && err.reauth,
    };
  }
  const { slots: inGame, profile: read, fresh } = reads;
  const input = { inGame, fingerprint: fingerprint(set, loadouts, inGame) };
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
  const plans = planSetSlots({ set, loadouts, inGame, armory, character, manifest, forceAll });
  const staging = planSetStaging(plans, set.characterId, queryClient);
  if (!current && mode !== "update-unsure") {
    // Preview displacements without reporting matches or missing items from old data.
    return { kind: "unsure", reason: fresh.inventory ? "slots" : "inventory", ...input, room: staging.room };
  }
  return { kind: "checked", ...input, startedAt, revision, manifest, staging, plans, forced: forceAll,
    profile: read, character };
}

function forceApply(check: Checked): Checked {
  return { ...check, forced: true, plans: check.plans.map(plan => plan.kind === "blocked"
    ? plan : { ...plan, kind: "apply", differences: [] }) };
}

const work = { exact: 1, "relabel-only": 2, apply: 3 };
function roomSteps(room: SetStaging["room"]) {
  return room.map(({ item, to }) =>
    [item.key, to.kind, to.kind === "character" && to.characterId, to.kind === "character" && !!to.equipped]);
}

/** A recheck can narrow the work. Extra writes or different displacements need a new preview. */
export function previewStillHolds(preview: SetCheck | undefined, check: Checked): boolean {
  if (!preview) return true;
  if (preview.kind === "error") return false;
  const room = preview.kind === "unsure" ? preview.room : preview.staging.room;
  if (JSON.stringify(roomSteps(check.staging.room)) !== JSON.stringify(roomSteps(room))) return false;
  if (preview.kind === "unsure") return check.forced && preview.fingerprint === check.fingerprint;
  if (preview.forced && !check.forced) return false;
  return check.plans.every(plan => {
    if (plan.kind === "blocked") return true;
    const old = preview.plans.find(p => p.index === plan.index);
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
export type SetCheckView = { checkAgain: boolean } & (
  | { kind: "idle" }
  | { kind: "checking" }
  | SetCheck
);

export function setCheckView({ checking, again, result, failed }: SetCheckState): SetCheckView {
  if (checking) return { kind: "checking", checkAgain: again };
  if (!result) {
    return failed
      ? { kind: "error", error: "Couldn't check with Bungie", reauth: false, checkAgain: true }
      : { kind: "idle", checkAgain: false };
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
