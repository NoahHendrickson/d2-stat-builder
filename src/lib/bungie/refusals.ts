// Telling Bungie's "no" apart from "something broke". Bungie sends ordinary refusals with
// an HTTP 5xx and the reason in the body, so the status alone can't decide: a refused write
// changed nothing, while a lost one may have landed.
import { BungieHttpError } from "./http";
import { LOADOUT_REAUTH_MESSAGE, type SlotActionResult } from "./ingame-loadouts";
import { BUNGIE_SUCCESS } from "./platform-response";
import { THROTTLED_MESSAGE, isThrottled } from "./throttle";

/** DestinyCharacterNotInTower and DestinyCannotPerformActionAtThisLocation: go to orbit first. */
const IN_ACTIVITY = new Set([1634, 1671]);

const SYSTEM_DISABLED = 5;

/** PlatformErrorCodes that report trouble, not a decision: the write may have landed. */
const TROUBLE = new Set([
  2, // TransportException
  3, // UnhandledException
  20, // UnhandledHttpException
  27, // ExternalServiceTimeout
  38, // ExternalServiceUnknown
  42, // ExternalServiceFailed
  1618, // DestinyUnexpectedError
  1626, // DestinyInternalError
  1643, // DestinyServiceFailure
  1645, // DestinyTransferFailed
  1649, // DestinyErrorDeserializationFailure
  1651, // DestinyShardRelayClientTimeout
  1652, // DestinyShardRelayProxyTimeout
  1688, // DestinyDirectBabelClientTimeout
]);

/** PlatformErrorCodes that are a decision even under a 5xx. One in neither list is unknown there. */
const REFUSALS = new Set([
  SYSTEM_DISABLED,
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

/** True when Bungie clearly refused a write, so nothing changed. False means it may have landed. */
export function isRefusal(err: unknown): boolean {
  if (!(err instanceof BungieHttpError) || err.code === undefined || err.code === BUNGIE_SUCCESS || TROUBLE.has(err.code)) return false;
  return err.status < 500 || REFUSALS.has(err.code) || isThrottled(err);
}

/** Why a Bungie write failed. One value, so a message never travels with another failure's code. */
export interface WriteFailure {
  message: string;
  /** Bungie's PlatformErrorCode, when it answered with one. For the logs. */
  code?: number;
  /** The write may have landed. */
  unknown?: true;
  /** Refused, and the next write would be too: in an activity, throttled past the retries, or Bungie is down. */
  blocked?: true;
}

/**
 * Describe a failed write. `doing` completes "Can't … during an activity"; `messages` is
 * our wording per code, with 1672 standing for every throttle.
 */
export function writeFailure(err: unknown, doing: string, messages: Record<number, string> = {}): WriteFailure {
  const { code, bungieMessage } = err instanceof BungieHttpError ? err : {};
  const inActivity = code !== undefined && IN_ACTIVITY.has(code);
  const throttled = isThrottled(err);
  let message = bungieMessage || (err instanceof Error ? err.message : "Bungie request failed");
  if (inActivity) message = `Can't ${doing} during an activity — go to orbit or a social space`;
  else if (throttled) message = messages[1672] ?? THROTTLED_MESSAGE;
  else if (code !== undefined && messages[code]) message = messages[code];
  return {
    message,
    ...(code !== undefined ? { code } : {}),
    ...(isRefusal(err) ? {} : { unknown: true }),
    ...(inActivity || throttled || code === SYSTEM_DISABLED ? { blocked: true } : {}),
  };
}

/** The result of an in-game loadout slot write (snapshot, relabel, clear, equip) that threw. */
export function slotFailure(err: unknown): Extract<SlotActionResult, { ok: false }> {
  if (err instanceof BungieHttpError && err.status === 401) {
    return { ok: false, error: LOADOUT_REAUTH_MESSAGE, reauth: true };
  }
  const { message: error, ...why } = writeFailure(err, "change in-game loadouts");
  return { ok: false, error, reauth: false, ...why };
}
