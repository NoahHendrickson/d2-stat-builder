// Telling Bungie's "no" apart from "something broke". Bungie sends ordinary refusals with
// an HTTP 5xx and the reason in the body, so the status alone can't decide: a refused write
// changed nothing, while a lost one may have landed.
import { BungieHttpError } from "./http";
import { LOADOUT_REAUTH_MESSAGE, type SlotActionResult } from "./ingame-loadouts";
import { BUNGIE_SUCCESS } from "./platform-response";
import { THROTTLED_MESSAGE, isThrottled } from "./throttle";

/** DestinyCharacterNotInTower and DestinyCannotPerformActionAtThisLocation: go to orbit first. */
const IN_ACTIVITY = new Set([1634, 1671]);

/**
 * PlatformErrorCodes that are a decision even under a 5xx. Codes that report trouble
 * (timeouts, 1618 DestinyUnexpectedError, 1643 DestinyServiceFailure, 1645
 * DestinyTransferFailed…) are left out on purpose, as is anything we don't recognise.
 */
const REFUSALS = new Set([
  5, // SystemDisabled
  1623, // DestinyItemNotFound
  1638, // DestinyItemFailedLevelCheck
  1639, // DestinyItemFailedUnlockCheck
  1640, // DestinyItemUnequippable
  1641, // DestinyItemUniqueEquipRestricted
  1642, // DestinyNoRoomInDestination
  1655, // DestinyCanOnlyEquipInGame
  1656, // DestinyCannotPerformActionOnEquippedItem
  1660, // DestinyItemNotTransferrable
  1663, // DestinyItemActionForbidden
  1673, // DestinyItemNotTransferrableHasSideEffects
  1674, // DestinyItemLocked
  1675, // DestinyCannotAffordMaterialRequirements
  1676, // DestinyFailedPlugInsertionRules
  1677, // DestinySocketNotFound
  1678, // DestinySocketActionNotAllowed
  1679, // DestinySocketAlreadyHasPlug
  1680, // DestinyPlugItemNotAvailable
  ...IN_ACTIVITY,
]);

/** True when Bungie refused a write because the character is in an activity. */
export const isInActivity = (code: number | undefined) => code !== undefined && IN_ACTIVITY.has(code);

/** True when Bungie clearly refused a write, so nothing changed. False means it may have landed. */
export function isRefusal(err: unknown): boolean {
  if (!(err instanceof BungieHttpError) || err.code === undefined || err.code === BUNGIE_SUCCESS) return false;
  return err.status < 500 || REFUSALS.has(err.code) || isThrottled(err);
}

/** The result of an in-game loadout slot write (snapshot, relabel, clear, equip) that threw. */
export function slotFailure(err: unknown): Extract<SlotActionResult, { ok: false }> {
  if (err instanceof BungieHttpError && err.status === 401) {
    return { ok: false, error: LOADOUT_REAUTH_MESSAGE, reauth: true };
  }
  const { code, bungieMessage } = err instanceof BungieHttpError ? err : {};
  let error = bungieMessage || (err instanceof Error ? err.message : "Bungie request failed");
  if (isInActivity(code)) error = "Can't change in-game loadouts during an activity — go to orbit or a social space";
  else if (isThrottled(err)) error = THROTTLED_MESSAGE;
  return {
    ok: false,
    error,
    reauth: false,
    ...(code !== undefined ? { code } : {}),
    ...(isRefusal(err) ? {} : { unknown: true }),
  };
}
