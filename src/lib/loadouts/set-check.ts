"use client";

// Checking an activity set against the game: re-read the profile and the character's
// in-game slots from Bungie, then plan every slot from those reads. Running a set starts
// with this, and the Apply dialog shows its result, so both judge a slot the same way.
import type { QueryClient } from "@tanstack/react-query";
import { planSetStaging, type SetStaging } from "./set-staging";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { rereadProfileResult } from "@/lib/armory/fresh-armory";
import type { RefreshResult } from "@/lib/armory/use-armory";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "./activity-sets";
import { fetchInGameLoadouts, InGameLoadoutsError, isSlotsFreshForSkip, type SlotsRead, freshAt, clockOffsetFor, SKIP_FRESHNESS_SLACK_MS } from "./ingame-save";
import { planSetSlots, type SetSlotPlan } from "./slot-match";
import { gearRevision } from "./gear-job";
import type { SavedLoadout } from "./types";

function fingerprint(set: ActivitySet, loadouts: readonly SavedLoadout[]) {
  return JSON.stringify([set, set.slots.map(s => loadouts.find(l => l.id === s.loadoutId))]);
}

export function reusableCheck(check: SetCheck | undefined, set: ActivitySet, loadouts: readonly SavedLoadout[],
  manifest: Manifest, armory: Armory): check is Extract<SetCheck, { ok: true }> {
  if (!check?.ok || !check.trusted || !check.profileRead || check.armory !== armory) return false;
  const now = Date.now();
  return check.revision === gearRevision() && check.manifest === manifest &&
    check.fingerprint === fingerprint(set, loadouts) && now - check.startedAt <= SKIP_FRESHNESS_SLACK_MS &&
    freshAt(check.profileMint, now + clockOffsetFor(check.inGame)) &&
    isSlotsFreshForSkip(set.characterId, check.inGame, now);
}

export type SetCheck =
  | {
      ok: true;
      plans: SetSlotPlan[];
      staging?: SetStaging;
      /**
       * The slots read was fresh enough to compare against. When false (or `forceAll`),
       * every runnable slot is planned "apply", with no differences.
       */
      trusted: boolean;
      fresh: boolean;
      inGame: SlotsRead;
      startedAt: number;
      revision: number;
      fingerprint: string;
      manifest: Manifest;
      profileMint?: number;
      armory: Armory;
      /**
       * False when every profile re-read failed and `armory` is the page's copy, which can
       * be minutes old: only the slots were read from the game.
       */
      profileRead: boolean;
      character: ArmoryCharacter;
    }
  | { ok: false; error: string; reauth: boolean };

/** A run can reuse an unchanged preview. Otherwise both reads and staging are refreshed. */
export async function checkForRun(
  request: Parameters<typeof checkActivitySet>[0] & { preview?: SetCheck },
): Promise<SetCheck> {
  const { preview, set, loadouts, manifest, armory, forceAll } = request;
  if (!reusableCheck(preview, set, loadouts, manifest, armory)) {
    return withCheckDeadline(checkActivitySet(request));
  }
  const check = forceAll ? forceApply(preview) : preview;
  // The inventory queue may have settled since the preview, even with no new gear job.
  return { ...check, staging: planSetStaging(check.plans, set.characterId, request.queryClient) };
}

export async function checkActivitySet({
  set,
  loadouts,
  armory,
  refreshArmory,
  manifest,
  forceAll = false,
  queryClient,
}: {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  /** Used when every profile re-read fails. */
  armory: Armory;
  /** Re-reads the profile from Bungie (useArmory's refetch). */
  refreshArmory: () => Promise<RefreshResult>;
  manifest: Manifest;
  /** Plan every slot as "apply" without comparing. */
  forceAll?: boolean;
  queryClient: QueryClient;
}): Promise<SetCheck> {
  // Both reads at once; the slots first, so a dead session or a slots error reports
  // without waiting out the profile's retries.
  const input = { startedAt: Date.now(), revision: gearRevision(), fingerprint: fingerprint(set, loadouts), manifest };
  const profilePromise = rereadProfileResult(refreshArmory, 0);
  let inGame: SlotsRead;
  try {
    inGame = await fetchInGameLoadouts(set.characterId);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Couldn't load your in-game loadouts",
      reauth: err instanceof InGameLoadoutsError && err.reauth,
    };
  }
  const read = await profilePromise;
  const current = read?.data ?? armory;
  const character = current.characters.find((c) => c.id === set.characterId);
  if (!character) {
    return { ok: false, error: "Its character is no longer on your account", reauth: false };
  }
  // Judge each read at its own receipt. A slow profile must not age the parallel slots read.
  const profileRead = !!read && !read.data.incomplete && freshAt(read.mintedAt, read.receivedAt + clockOffsetFor(inGame));
  const fresh = input.revision === gearRevision() && isSlotsFreshForSkip(set.characterId, inGame);
  const trusted = fresh && !forceAll;
  const plans = planSetSlots({
    set,
    loadouts,
    inGame,
    armory: current,
    character,
    manifest,
    trustSlots: trusted,
  });
  const staging = profileRead ? planSetStaging(plans, set.characterId, queryClient) : undefined;
  return { ok: true, ...input, staging, plans, trusted, fresh, inGame, profileMint: read?.mintedAt, armory: current, profileRead, character };
}

type Checked = Extract<SetCheck, { ok: true }>;

export function forceApply(check: Checked): Checked {
  return { ...check, trusted: false, plans: check.plans.map(plan => plan.kind === "blocked"
    ? plan : { ...plan, kind: "apply", differences: [] }) };
}

const work = { exact: 1, "relabel-only": 2, apply: 3 };
function roomSteps(check: Checked) {
  return check.staging?.room.map(({ item, to }) =>
    [item.key, to.kind, to.kind === "character" && to.characterId, to.kind === "character" && !!to.equipped]) ?? [];
}

/** A recheck can narrow the work. Extra writes or different displacements need a new preview. */
export function previewStillHolds(preview: SetCheck | undefined, check: Checked, forceAll: boolean): boolean {
  if (!preview) return true;
  if (!preview.ok) return false;
  if (JSON.stringify(roomSteps(check)) !== JSON.stringify(roomSteps(preview))) return false;
  return check.plans.every(plan => {
    if (plan.kind === "blocked") return true;
    const old = preview.plans.find(p => p.index === plan.index);
    return old && old.kind !== "blocked" && (forceAll || work[plan.kind] <= work[old.kind])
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
  | { kind: "error"; error: string }
  /** stale: Bungie sent an older copy of the slots, so every slot is planned "apply". */
  | { kind: "stale" | "no-profile" | "checked"; plans: SetSlotPlan[] }
);

export function setCheckView({ checking, again, result, failed }: SetCheckState): SetCheckView {
  if (checking) return { kind: "checking", checkAgain: again };
  if (!result) {
    return failed
      ? { kind: "error", error: "Couldn't check with Bungie", checkAgain: true }
      : { kind: "idle", checkAgain: false };
  }
  // A dead session signs in again instead.
  if (!result.ok) return { kind: "error", error: result.error, checkAgain: !result.reauth };
  const kind = !result.trusted ? "stale" : !result.profileRead ? "no-profile" : "checked";
  return { kind, plans: result.plans, checkAgain: kind !== "checked" };
}

/** How long the Apply dialog waits for a check before it gives up and Apply comes back. */
export const SET_CHECK_DEADLINE_MS = 30_000;

/** `check`, or an error once `ms` pass without an answer (neither read has a timeout). */
export function withCheckDeadline(check: Promise<SetCheck>, ms = SET_CHECK_DEADLINE_MS): Promise<SetCheck> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SetCheck>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: "Bungie didn't answer in time", reauth: false }), ms);
  });
  return Promise.race([check, late]).finally(() => clearTimeout(timer));
}
