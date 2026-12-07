"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { LoadoutWeapon } from "@/lib/armory/weapons";
import { toast } from "@/lib/toast";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import { createStore, useStore } from "@/lib/create-store";
import {
  isFullyApplied,
  LOADOUT_ACTION_GAP_MS,
  type InGameLoadoutSlot,
  type InGameLoadoutsResponse,
  type InGameSlotChoice,
  type SlotActionResult,
  type SlotRequest,
  type SnapshotRequest,
} from "@/lib/bungie/ingame-loadouts";
import { applySavedLoadout, type ApplyOutcome } from "./apply-client";
import { equippedGearItems } from "./equipped-gear";
import {
  socketsAfterApply,
  spotsAfterApply,
  withKnownSockets,
  withKnownSpots,
} from "./known-moves";

export type { InGameSlotChoice, SlotActionResult };

/**
 * Bungie can serve the old slots for a while after one changes, so a read is only taken
 * once its profile was built after the write. Until then the slots shown are what this
 * app wrote (or, after an equip, what was there before), so copying from them waits.
 */
const SLOT_REREAD_DELAY_MS = 3000;
const SLOT_REREAD_TRIES = 5;
/** Bungie's clock and ours needn't agree to the second. */
const CLOCK_SLACK_MS = 2000;
/**
 * Maximum age of a freshly fetched in-game loadouts snapshot to trust it for skipping
 * unchanged slots. Bungie caches GetProfile aggressively; a response minted more than
 * this before the fetch started may predate a recent in-game edit.
 */
export const SKIP_FRESHNESS_SLACK_MS = 5000;

/** Characters whose slots are waiting on a read newer than a write, and how many writes. */
const settling = createStore<ReadonlyMap<string, number>>(new Map());
/** Epoch ms (browser clock) of the most recent in-game slot write we initiated per character. */
const lastSlotWriteAt = new Map<string, number>();

/** Remember that this app is mutating (or just mutated) one of `characterId`'s in-game slots. */
export function recordSlotWrite(characterId: string, at: number = Date.now()): void {
  const prev = lastSlotWriteAt.get(characterId);
  if (prev === undefined || at > prev) lastSlotWriteAt.set(characterId, at);
}

/**
 * Shared write-freshness rule: true when Bungie built `mintedAt` clearly after `writeAt`
 * (translated to server time via `clockOffsetMs` so skewed browser clocks can't fool it).
 */
export function mintedAfterWrite(
  mintedAt: number | undefined,
  writeAt: number | undefined,
  clockOffsetMs = 0,
): boolean {
  if (writeAt === undefined) return true;
  if (typeof mintedAt !== "number" || !Number.isFinite(mintedAt)) return false;
  return mintedAt >= writeAt + clockOffsetMs + CLOCK_SLACK_MS;
}

/**
 * Pure freshness check for deciding whether an in-game loadouts read is safe to skip
 * unchanged slots against. Uses `serverNow` (server UTC clock) to avoid browser clock
 * skew; falls back to `receivedAt` only when talking to an older server without `serverNow`.
 */
export function isMintedFresh({
  mintedAt,
  serverNow,
  receivedAt,
  lastWriteAt,
  isSettling,
}: {
  mintedAt: number | undefined;
  serverNow: number | undefined;
  receivedAt: number;
  lastWriteAt: number | undefined;
  isSettling: boolean;
}): boolean {
  if (typeof mintedAt !== "number" || !Number.isFinite(mintedAt)) return false;
  if (isSettling) return false;
  const hasServerClock = typeof serverNow === "number" && Number.isFinite(serverNow);
  const referenceNow = hasServerClock ? serverNow : receivedAt;
  const clockOffsetMs = hasServerClock ? serverNow - receivedAt : 0;
  if (!mintedAfterWrite(mintedAt, lastWriteAt, clockOffsetMs)) return false;
  return mintedAt >= referenceNow - SKIP_FRESHNESS_SLACK_MS;
}

/** Whether a fresh in-game slots response is safe to trust for skipping unchanged slots. */
export function isSlotsFreshForSkip(
  characterId: string,
  response: Pick<InGameLoadoutsResponse, "mintedAt" | "serverNow">,
  receivedAt: number = Date.now(),
): boolean {
  return isMintedFresh({
    mintedAt: response.mintedAt,
    serverNow: response.serverNow,
    receivedAt,
    lastWriteAt: lastSlotWriteAt.get(characterId),
    isSettling: settling.get().has(characterId),
  });
}

function clockOffsetFor(
  response: Pick<InGameLoadoutsResponse, "serverNow">,
  receivedAt: number,
): number {
  return typeof response.serverNow === "number" && Number.isFinite(response.serverNow)
    ? response.serverNow - receivedAt
    : 0;
}

/** Whether `response` was clearly minted after the last slot write we made on `characterId`. */
export function isReadNewerThanWrite(
  characterId: string,
  response: Pick<InGameLoadoutsResponse, "mintedAt" | "serverNow">,
  receivedAt: number = Date.now(),
): boolean {
  return mintedAfterWrite(
    response.mintedAt,
    lastSlotWriteAt.get(characterId),
    clockOffsetFor(response, receivedAt),
  );
}

/**
 * Whether cached slots on the page are safe to preview match badges against before a run
 * starts. Shares the exact `mintedAfterWrite` rule used by `rereadInGameSlots` and
 * `isSlotsFreshForSkip`, so a settled read is always fresh for preview too.
 */
export function isSlotsFreshForPreview(
  characterId: string,
  response: Pick<InGameLoadoutsResponse, "mintedAt" | "serverNow">,
  receivedAt: number = Date.now(),
): boolean {
  if (settling.get().has(characterId)) return false;
  return isReadNewerThanWrite(characterId, response, receivedAt);
}

/** Patch one slot in the shared in-game loadouts cache without touching `mintedAt`. */
function patchCachedSlot(
  queryClient: QueryClient,
  characterId: string,
  loadoutIndex: number,
  patch: Partial<InGameLoadoutSlot>,
): void {
  queryClient.setQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey(characterId), (prev) =>
    prev && {
      ...prev,
      slots: prev.slots.map((s) => (s.index === loadoutIndex ? { ...s, ...patch } : s)),
    },
  );
}

/**
 * Record a landed snapshot and optimistically update the shared in-game slots cache so
 * every view reflects the new gear and labels immediately. Preserves `mintedAt` untouched
 * so freshness checks still require a real post-write read from Bungie.
 */
export function slotSnapshotLanded({
  queryClient,
  character,
  choice,
  pieces,
  weapons = [],
}: {
  queryClient: QueryClient;
  character: ArmoryCharacter;
  choice: InGameSlotChoice;
  pieces: readonly ArmorPiece[];
  weapons?: readonly LoadoutWeapon[];
}): void {
  recordSlotWrite(character.id);
  const { loadoutIndex, ...labels } = choice;
  const items = equippedGearItems(character, pieces, weapons);
  patchCachedSlot(queryClient, character.id, loadoutIndex, {
    ...labels,
    empty: false,
    ...(items.length > 0 ? { items } : {}),
  });
}

function markSettling(characterId: string, change: 1 | -1) {
  const next = new Map(settling.get());
  const count = (next.get(characterId) ?? 0) + change;
  if (count > 0) next.set(characterId, count);
  else next.delete(characterId);
  settling.set(next);
}

/**
 * Mark `characterId`'s slots as settling (locking slot copying while writes are in flight)
 * and return an idempotent release function.
 */
export function holdSlotsSettling(characterId: string): () => void {
  markSettling(characterId, 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    markSettling(characterId, -1);
  };
}

const NONE_SETTLING: ReadonlyMap<string, number> = new Map();

/** Whether this character's slots may still show what was there before a write. */
export function useSlotsSettling(characterId: string | undefined): boolean {
  return useStore(settling, NONE_SETTLING).has(characterId ?? "");
}

/**
 * Re-read a character's slots once Bungie has caught up with a write made at `since`.
 * Uses the same `mintedAfterWrite` check as skipping so a settled read is always fresh;
 * a read from before the write is dropped, and if none catches up the slots stay as-is.
 */
export async function rereadInGameSlots(
  queryClient: QueryClient,
  characterId: string,
  since: number = Date.now(),
): Promise<void> {
  markSettling(characterId, 1);
  try {
    const writeAt = Math.max(since, lastSlotWriteAt.get(characterId) ?? -Infinity);
    for (let i = 0; i < SLOT_REREAD_TRIES; i++) {
      await new Promise((r) => setTimeout(r, SLOT_REREAD_DELAY_MS));
      const fresh = await fetchInGameLoadouts(characterId).catch(() => null);
      const receivedAt = Date.now();
      const clockOffsetMs =
        fresh && typeof fresh.serverNow === "number" && Number.isFinite(fresh.serverNow)
          ? fresh.serverNow - receivedAt
          : 0;
      if (fresh && mintedAfterWrite(fresh.mintedAt, writeAt, clockOffsetMs)) {
        queryClient.setQueryData(inGameLoadoutsKey(characterId), fresh);
        return;
      }
    }
  } finally {
    markSettling(characterId, -1);
  }
}

export const waitBetweenLoadoutActions = () =>
  new Promise((r) => setTimeout(r, LOADOUT_ACTION_GAP_MS));

/**
 * Enforce Bungie's 1 s gap between consecutive loadout actions (snapshot, relabel, equip),
 * measured from when the previous action finished so slow/retried calls never bunch up.
 */
export function createLoadoutActionGap() {
  let lastFinishedAt = -Infinity;
  return {
    async wait() {
      const remaining = lastFinishedAt + LOADOUT_ACTION_GAP_MS - Date.now();
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    },
    mark() {
      lastFinishedAt = Date.now();
    },
  };
}

/** The query key every view of a character's in-game slots shares. */
export const inGameLoadoutsKey = (characterId: string | undefined) =>
  ["ingame-loadouts", characterId] as const;

/** A failed slot load; `reauth` when the session is gone and the player must sign in again. */
export class InGameLoadoutsError extends Error {
  constructor(
    message: string,
    readonly reauth: boolean,
  ) {
    super(message);
  }
}

/** The character's in-game loadout slots and the identifiers they can carry. */
export async function fetchInGameLoadouts(characterId: string): Promise<InGameLoadoutsResponse> {
  const res = await fetch(`/api/bungie/ingame-loadouts?characterId=${encodeURIComponent(characterId)}`);
  const data = (await res.json().catch(() => null)) as
    | (Partial<InGameLoadoutsResponse> & { error?: string; reauth?: boolean })
    | null;
  if (!res.ok || !data?.slots || !data.identifiers) {
    throw new InGameLoadoutsError(
      data?.error ?? "Couldn't load your in-game loadouts",
      data?.reauth === true,
    );
  }
  return {
    slots: data.slots,
    identifiers: data.identifiers,
    ...(typeof data.mintedAt === "number" ? { mintedAt: data.mintedAt } : {}),
    ...(typeof data.serverNow === "number" ? { serverNow: data.serverNow } : {}),
  };
}

/** Every piece equipped and every planned mod socketed — what the slot is about to capture. */
export const fullyApplied = isFullyApplied;

/** One action on the in-game loadouts route without recording a slot write. Never throws. */
async function slotRequest(method: "POST" | "PATCH" | "PUT" | "DELETE", body: SlotRequest): Promise<SlotActionResult> {
  try {
    const res = await fetch("/api/bungie/ingame-loadouts", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as
      | { error?: string; reauth?: boolean }
      | null;
    return { ok: false, error: data?.error ?? "Bungie request failed", reauth: data?.reauth === true };
  } catch {
    return { ok: false, error: "Check your connection and try again", reauth: false };
  }
}

/**
 * One mutating write on the in-game loadouts route. Records the write when sent AND when
 * it settles so a dropped connection still invalidates freshness checks.
 */
async function slotWrite(method: "POST" | "PATCH" | "DELETE", body: SlotRequest): Promise<SlotActionResult> {
  recordSlotWrite(body.characterId);
  try {
    return await slotRequest(method, body);
  } finally {
    recordSlotWrite(body.characterId);
  }
}

/** Save what `characterId` is wearing into an in-game slot. Never throws. */
export const snapshotInGame = (characterId: string, choice: InGameSlotChoice) =>
  slotWrite("POST", { characterId, ...choice } satisfies SnapshotRequest);

/** Equip an existing in-game slot onto `characterId` in one Bungie call. Never throws. */
export const equipInGameSlot = (characterId: string, loadoutIndex: number) =>
  slotRequest("PUT", { characterId, loadoutIndex });

/** Empty an in-game slot — gear and labels both. Never throws. */
export const clearInGameSlot = (characterId: string, loadoutIndex: number) =>
  slotWrite("DELETE", { characterId, loadoutIndex });

/**
 * Change a filled slot's name, icon and colour, leaving its gear alone. Every view of the
 * slot updates as soon as Bungie accepts it. A dead session signs out. Never throws.
 */
export async function relabelInGameSlot({
  characterId,
  choice,
  queryClient,
}: {
  characterId: string;
  choice: InGameSlotChoice;
  queryClient: QueryClient;
}): Promise<SlotActionResult> {
  const { loadoutIndex, ...labels } = choice;
  const result = await slotWrite("PATCH", { characterId, ...choice } satisfies SnapshotRequest);
  if (result.ok) {
    patchCachedSlot(queryClient, characterId, loadoutIndex, labels);
  } else if (result.reauth) {
    // The route cleared the dead session; forget the local player data too.
    void handleSessionExpired(queryClient);
  }
  return result;
}

export interface ClearSlotsResult {
  /** How many slots were emptied, from the front of `indexes`. */
  cleared: number;
  /** The slot that stopped the run; the ones after it weren't tried. */
  failure?: { index: number; error: string; reauth: boolean };
}

/**
 * Empty several of a character's in-game slots, one request a second, stopping at the
 * first failure: Bungie's errors here (throttling, a dead session) would hit the rest
 * too. Each emptied slot is marked empty in the shared slots query as it lands, so
 * every open view drops it; a refetch then confirms. A dead session signs out.
 * Never throws.
 */
export async function clearInGameSlots({
  characterId,
  indexes,
  queryClient,
  onProgress,
}: {
  characterId: string;
  indexes: readonly number[];
  queryClient: QueryClient;
  onProgress?: (cleared: number) => void;
}): Promise<ClearSlotsResult> {
  let cleared = 0;
  let failure: ClearSlotsResult["failure"];
  for (const index of indexes) {
    if (cleared > 0) await waitBetweenLoadoutActions();
    const result = await clearInGameSlot(characterId, index);
    if (!result.ok) {
      failure = { index, error: result.error, reauth: result.reauth };
      break;
    }
    cleared++;
    patchCachedSlot(queryClient, characterId, index, { items: [], empty: true });
    onProgress?.(cleared);
  }
  // The route cleared the dead session; forget the local player data too.
  if (failure?.reauth) void handleSessionExpired(queryClient);
  else void rereadInGameSlots(queryClient, characterId);
  return { cleared, failure };
}

/**
 * Return the settled snapshot outcome for an apply: uses the server-side snapshot result
 * from the stream when present (stream reauth is already handled in `apply-client.ts`),
 * or falls back to the standalone snapshot route (handling its reauth via `handleSessionExpired`).
 */
export async function settleSnapshot(
  outcome: Pick<ApplyOutcome, "snapshot">,
  characterId: string,
  choice: InGameSlotChoice,
  queryClient: QueryClient,
): Promise<SlotActionResult> {
  if (outcome.snapshot) return outcome.snapshot;
  await waitBetweenLoadoutActions();
  const snapshot = await snapshotInGame(characterId, choice);
  if (!snapshot.ok && snapshot.reauth) void handleSessionExpired(queryClient);
  return snapshot;
}

/**
 * Save a saved loadout into an in-game slot. Bungie can only snapshot what a character
 * is wearing, so this equips the loadout first and snapshots only if the whole apply
 * landed — a half-applied character would overwrite the slot with the wrong build.
 * Returns the apply outcome (null when the apply request itself failed, already
 * reported) so the caller can refresh its gear either way.
 */
export async function saveLoadoutInGame({
  choice,
  queryClient,
  ...apply
}: Parameters<typeof applySavedLoadout>[0] & {
  choice: InGameSlotChoice;
}): Promise<ApplyOutcome | null> {
  recordSlotWrite(apply.character.id);
  const outcome = await applySavedLoadout({ ...apply, queryClient, snapshot: choice });
  recordSlotWrite(apply.character.id);
  if (!outcome) return null;
  // Stopped from the progress card or lost connection (already reported); leave the slot alone.
  if (outcome.cancelled || outcome.unknown) return outcome;

  const slot = `in-game loadout ${choice.loadoutIndex + 1}`;
  if (!fullyApplied(outcome)) {
    toast.warning(
      "Not saved in-game",
      `The loadout didn't fully apply, so ${slot} was left as it was`,
    );
    return outcome;
  }

  const snapshot = await settleSnapshot(outcome, apply.character.id, choice, queryClient);
  if (!snapshot.ok) {
    toast.error(`Couldn't save to ${slot}`, snapshot.error);
    return outcome;
  }

  const ownedPieces = Array.isArray(apply.armory) ? (apply.armory as ArmorPiece[]) : [...apply.armory];
  const base = {
    characters: [apply.character],
    pieces: ownedPieces,
    weapons: [...(apply.weapons ?? [])],
  } as unknown as Armory;
  const spots = spotsAfterApply(new Map(), base, outcome.equip, apply.character.id);
  const sockets = socketsAfterApply(new Map(), outcome.items);
  const updated = withKnownSockets(withKnownSpots(base, spots), sockets, apply.manifest);
  slotSnapshotLanded({
    queryClient,
    character: updated.characters[0],
    choice,
    pieces: updated.pieces,
    weapons: updated.weapons ?? [],
  });

  // Skips are known before anything is sent (a mod with no socket, a subclass this
  // character lacks); retrying wouldn't place them, so the slot is saved without them.
  toast.success(
    `Saved to ${slot}`,
    outcome.plan.skipped.length > 0
      ? "Some of the loadout couldn't be applied, so the in-game copy is missing it"
      : undefined,
  );
  return outcome;
}
