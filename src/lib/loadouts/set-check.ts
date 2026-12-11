"use client";

// Checking an activity set against the game: re-read the profile and the character's
// in-game slots from Bungie, then plan every slot from those reads. Running a set starts
// with this, and the Apply dialog shows its result, so both judge a slot the same way.
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { rereadProfile } from "@/lib/armory/fresh-armory";
import type { RefreshResult } from "@/lib/armory/use-armory";
import type { InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "./activity-sets";
import { fetchInGameLoadouts, InGameLoadoutsError, isSlotsFreshForSkip } from "./ingame-save";
import { planSetSlots, type SetSlotPlan } from "./slot-match";
import type { SavedLoadout } from "./types";

export type SetCheck =
  | {
      ok: true;
      plans: SetSlotPlan[];
      /**
       * The slots read was fresh enough to compare against. When false (or `forceAll`),
       * every runnable slot is planned "apply", with no differences.
       */
      trusted: boolean;
      inGame: InGameLoadoutsResponse;
      /** Browser clock when the slots arrived. */
      receivedAt: number;
      armory: Armory;
      /**
       * False when every profile re-read failed and `armory` is the page's copy, which can
       * be minutes old: only the slots were read from the game.
       */
      profileRead: boolean;
      character: ArmoryCharacter;
    }
  | { ok: false; error: string; reauth: boolean };

export async function checkActivitySet({
  set,
  loadouts,
  armory,
  refreshArmory,
  manifest,
  forceAll = false,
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
}): Promise<SetCheck> {
  // Both reads at once; the slots first, so a dead session or a slots error reports
  // without waiting out the profile's retries.
  const profilePromise = rereadProfile(refreshArmory, 0);
  let inGame: InGameLoadoutsResponse;
  try {
    inGame = await fetchInGameLoadouts(set.characterId);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Couldn't load your in-game loadouts",
      reauth: err instanceof InGameLoadoutsError && err.reauth,
    };
  }
  const receivedAt = Date.now();
  const read = await profilePromise;
  const current = read ?? armory;
  const character = current.characters.find((c) => c.id === set.characterId);
  if (!character) {
    return { ok: false, error: "Its character is no longer on your account", reauth: false };
  }
  const trusted = !forceAll && isSlotsFreshForSkip(set.characterId, inGame, receivedAt);
  const plans = planSetSlots({
    set,
    loadouts,
    inGame,
    armory: current,
    character,
    manifest,
    trustSlots: trusted,
  });
  return { ok: true, plans, trusted, inGame, receivedAt, armory: current, profileRead: !!read, character };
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

/** What the Apply dialog shows for its check (see RunConfirmDialog). */
export interface SetCheckView {
  /** The line under the slot list. */
  notice?: "checking" | "error" | "stale" | "no-profile" | "checked";
  /** With notice "error". */
  error?: string;
  /** The per-slot plans of a finished check. */
  plans?: SetSlotPlan[];
  /**
   * Offer Check again: Bungie sent an older copy of the slots, so reading them again in a
   * few seconds can still compare them. It stays while that re-check runs.
   */
  checkAgain: boolean;
  /** Apply in-game can start: no check is running. */
  canApply: boolean;
}

export function setCheckView(state: SetCheckState): SetCheckView {
  if (state.checking) return { notice: "checking", checkAgain: state.again, canApply: false };
  const { result } = state;
  if (!result?.ok) {
    const error = result ? result.error : state.failed ? "Couldn't check with Bungie" : undefined;
    return error ? { notice: "error", error, checkAgain: false, canApply: true } : { checkAgain: false, canApply: true };
  }
  const notice = !result.trusted ? "stale" : !result.profileRead ? "no-profile" : "checked";
  return { notice, plans: result.plans, checkAgain: !result.trusted, canApply: true };
}
