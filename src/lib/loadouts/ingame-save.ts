"use client";

import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { ProfileRead } from "@/lib/armory/fresh-armory";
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
export const SLOT_REREAD_DELAY_MS = 3000;
export const SLOT_REREAD_TRIES = 5;
/** Bungie's clock and ours needn't agree to the second. */
const CLOCK_SLACK_MS = 2000;

/** Characters whose slots are waiting on a read newer than a write, and how many writes. */
const settling = createStore<ReadonlyMap<string, number>>(new Map());
/** Epoch ms (browser clock) of the most recent in-game slot write we initiated per character. */
const lastSlotWriteAt = new Map<string, number>();
const writeEpoch = new Map<string, number>();

/** Read provenance survives structural sharing and copies in the query cache. */
export interface SlotsRead extends InGameLoadoutsResponse {
  stamp: { started: number; receivedAt: number; epoch: number; sequence: number };
}

const accepted = new Map<string, { sequence: number; mint: number }>();
let sequence = 0;

function readOrder(id: string, { stamp, mintedAt }: SlotsRead): "fresh" | "behind-accepted" | "stale" {
  const last = accepted.get(id);
  if (editingSlots.get().has(id)) return "stale";
  if (stamp.epoch !== (writeEpoch.get(id) ?? 0) || stamp.started < (lastSlotWriteAt.get(id) ?? 0)
    || (last && stamp.sequence < last.sequence)) return "stale";
  return last && (mintedAt ?? -Infinity) < last.mint ? "behind-accepted" : "fresh";
}

export function rememberRead(id: string, { stamp, mintedAt }: SlotsRead) {
  accepted.set(id, { sequence: stamp.sequence, mint: mintedAt ?? -Infinity });
}

/** Remember that this app is mutating (or just mutated) one of `characterId`'s in-game slots. */
export function recordSlotWrite(characterId: string, at: number = Date.now()): void {
  writeEpoch.set(characterId, (writeEpoch.get(characterId) ?? 0) + 1);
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
  margin = CLOCK_SLACK_MS,
): boolean {
  if (writeAt === undefined) return true;
  if (typeof mintedAt !== "number" || !Number.isFinite(mintedAt)) return false;
  return mintedAt >= writeAt + clockOffsetMs + margin;
}

/** A cached snapshot can still be correct. Require a timestamp and respect any known write. */
function mintIsCurrent(characterId: string, mintedAt: number | undefined, clockOffsetMs: number) {
  return Number.isFinite(mintedAt) && mintedAfterWrite(mintedAt, lastSlotWriteAt.get(characterId), clockOffsetMs);
}

/** The slot check guards the pair against in-flight writes. Inventory can independently lag a completed save. */
export function isProfileFreshForSkip(characterId: string, profile: ProfileRead, clockOffsetMs: number) {
  return mintIsCurrent(characterId, profile.mintedAt, clockOffsetMs);
}

// Age alone never invalidates a read. Both the page and the dialog must clear the same write guards.
function slotsFreshness(characterId: string, response: SlotsRead) {
  if (settling.get().has(characterId) || !mintIsCurrent(characterId, response.mintedAt, clockOffsetFor(response))) {
    return "stale";
  }
  return readOrder(characterId, response);
}

export function isSlotsFreshForSkip(characterId: string, response: SlotsRead): boolean {
  return slotsFreshness(characterId, response) === "fresh";
}

/** Keep the page copy eligible only while the query still holds that exact accepted read (gcTime: 0). */
export function newerVerifiedSlots(queryClient: QueryClient, characterId: string, first: SlotsRead, retry: SlotsRead) {
  if (slotsFreshness(characterId, first) !== "behind-accepted" || slotsFreshness(characterId, retry) !== "behind-accepted") return;
  const cached = queryClient.getQueryData<SlotsRead>(inGameLoadoutsKey(characterId));
  const last = accepted.get(characterId);
  if (cached?.stamp && last && cached.stamp.sequence === last.sequence && cached.mintedAt === last.mint
    && isSlotsFreshForSkip(characterId, cached)) return cached;
}

export function clockOffsetFor({ serverNow, stamp }: SlotsRead): number {
  return typeof serverNow === "number" && Number.isFinite(serverNow) ? serverNow - stamp.receivedAt : 0;
}

/** Whether the server built this read after our last write on the character. */
export function isReadNewerThanWrite(characterId: string, response: SlotsRead): boolean {
  return readOrder(characterId, response) === "fresh" && mintedAfterWrite(
    response.mintedAt, lastSlotWriteAt.get(characterId), clockOffsetFor(response),
  );
}

/**
 * Make `response` the page's slots for `characterId` when Bungie minted it clearly after
 * our last write there (and after `since`, when given); an older read is dropped so it
 * can't undo an optimistic update. Returns whether it was stored.
 */
export function storeSlotsRead(
  queryClient: QueryClient,
  characterId: string,
  response: SlotsRead,
  since?: number,
): boolean {
  const cached = queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey(characterId));
  if (readOrder(characterId, response) !== "fresh" || (cached?.mintedAt ?? -Infinity) > (response.mintedAt ?? -Infinity)) return false;
  const lastWrite = lastSlotWriteAt.get(characterId);
  const writeAt = since === undefined ? lastWrite : Math.max(since, lastWrite ?? -Infinity);
  if (!mintedAfterWrite(response.mintedAt, writeAt, clockOffsetFor(response))) return false;
  rememberRead(characterId, response);
  queryClient.setQueryData(inGameLoadoutsKey(characterId), response);
  return true;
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
  editGap.mark();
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
  { verification, lockCopies = true }: {
    verification?: { matches: (response: InGameLoadoutsResponse) => boolean; onRead?: () => void };
    lockCopies?: boolean;
  } = {},
): Promise<InGameLoadoutsResponse | undefined> {
  const epoch = writeEpoch.get(characterId);
  let latest: InGameLoadoutsResponse | undefined;
  const release = lockCopies ? holdSlotsSettling(characterId) : undefined;
  try {
    // Set verification can follow a lengthy final equip. Count time since the last
    // slot write once, then return to the original schedule if the first read lags.
    const written = lastSlotWriteAt.get(characterId);
    const delays = Array<number>(SLOT_REREAD_TRIES).fill(SLOT_REREAD_DELAY_MS);
    if (verification && written !== undefined && written >= since) {
      const credit = Math.min(SLOT_REREAD_DELAY_MS, Math.max(0, Date.now() - written));
      delays[0] -= credit;
      delays[1] += credit;
    }
    for (const delay of delays) {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      // The next quick edit owns the confirming read. Never interrupt set verification.
      if (!verification && (editingSlots.get().has(characterId) || epoch !== writeEpoch.get(characterId))) break;
      verification?.onRead?.();
      const fresh = await fetchInGameLoadouts(characterId).catch(() => null);
      if (fresh && storeSlotsRead(queryClient, characterId, fresh, since)) {
        latest = fresh;
        if (!verification || verification.matches(fresh)) break;
      }
    }
    return latest;
  } finally {
    release?.();
  }
}

export const waitBetweenLoadoutActions = () =>
  new Promise((r) => setTimeout(r, LOADOUT_ACTION_GAP_MS));

/**
 * Enforce Bungie's 1 s gap between consecutive loadout actions (snapshot, relabel, equip),
 * measured from completion so slow or retried calls never bunch up.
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
export async function fetchInGameLoadouts(characterId: string): Promise<SlotsRead> {
  const stamp = { started: Date.now(), epoch: writeEpoch.get(characterId) ?? 0, sequence: ++sequence };
  const res = await fetch(`/api/bungie/ingame-loadouts?characterId=${encodeURIComponent(characterId)}`, {
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => null)) as
    | (Partial<InGameLoadoutsResponse> & { error?: string; reauth?: boolean })
    | null;
  if (!res.ok || !data?.slots || !data.identifiers) {
    throw new InGameLoadoutsError(
      data?.error ?? "Couldn't load your in-game loadouts",
      data?.reauth === true,
    );
  }
  const response = {
    slots: data.slots,
    identifiers: data.identifiers,
    ...(typeof data.mintedAt === "number" ? { mintedAt: data.mintedAt } : {}),
    ...(typeof data.serverNow === "number" ? { serverNow: data.serverNow } : {}),
  };
  return { ...response, stamp: { ...stamp, receivedAt: Date.now() } };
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
    const data = (await res.json().catch(() => null)) as
      | SlotActionResult
      | { ok?: undefined; error?: string; reauth?: boolean }
      | null;
    if (data?.ok === true && res.ok) return { ok: true };
    // The route's own answer says whether the write may have landed. Others only have a status.
    if (data?.ok === false) return data;
    const refused = data?.ok ? null : data;
    return { ok: false, error: refused?.error ?? "Bungie request failed", reauth: refused?.reauth === true,
      ...(res.status >= 500 || res.ok ? { unknown: true } : {}) };
  } catch {
    return { ok: false, error: "Check your connection and try again", reauth: false, unknown: true };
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
    editGap.mark();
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

// Quick slot edits share Bungie's action gap across dialogs, batches and characters.
// Only the affected slots are reserved. Gear jobs still use their own serialization.
const noEdits: ReadonlyMap<string, ReadonlySet<number>> = new Map();
const editingSlots = createStore(noEdits);
// Carry a prior snapshot or failed write's copy guard across a superseded read
// and all queued edits, until the last one starts its own confirming read.
const copyHolds = new Map<string, () => void>();
const editGap = createLoadoutActionGap();
let editTail = Promise.resolve();

export function useSlotEdits() {
  return useStore(editingSlots, noEdits);
}

interface SlotEdits {
  characterId: string;
  indexes: readonly number[];
  queryClient: QueryClient;
  onProgress?: (cleared: number) => void;
}

/** Preview every requested change immediately. If Bungie refuses a batch, restore
 * only the failed and untried slots. Other clicks keep their own place in line. */
async function editSlots(
  { characterId, indexes, queryClient, onProgress }: SlotEdits,
  labels?: Omit<InGameSlotChoice, "loadoutIndex">,
): Promise<ClearSlotsResult> {
  const queryKey = inGameLoadoutsKey(characterId);
  const before = queryClient.getQueryData<InGameLoadoutsResponse>(queryKey);
  const reserved = new Set(editingSlots.get().get(characterId));
  const conflict = indexes.find((i) => reserved.has(i));
  if (conflict !== undefined) {
    return { cleared: 0, failure: { index: conflict, error: "Slot is being updated", reauth: false } };
  }
  // The picker can unmount on confirm. Keep its gcTime: 0 query alive through rollback.
  const release = new QueryObserver(queryClient, { queryKey, enabled: false, gcTime: 0 }).subscribe(() => {});
  if (settling.get().has(characterId) && !copyHolds.has(characterId)) {
    copyHolds.set(characterId, holdSlotsSettling(characterId));
  }
  for (const index of indexes) reserved.add(index);
  editingSlots.set(new Map(editingSlots.get()).set(characterId, reserved));
  recordSlotWrite(characterId);
  for (const index of indexes) {
    patchCachedSlot(queryClient, characterId, index, labels ?? { items: [], empty: true });
  }

  let cleared = 0;
  let failure: ClearSlotsResult["failure"];
  const run = async () => {
    for (const index of indexes) {
      await editGap.wait();
      const result = labels
        ? await slotWrite("PATCH", { characterId, loadoutIndex: index, ...labels })
        : await clearInGameSlot(characterId, index);
      if (!result.ok) {
        failure = { index, error: result.error, reauth: result.reauth };
        break;
      }
      cleared++;
      onProgress?.(cleared);
    }
  };
  const work = editTail.then(run);
  editTail = work.catch(() => {});
  try {
    await work;
    if (failure?.reauth) void handleSessionExpired(queryClient);
    return { cleared, failure };
  } finally {
    if (failure && !copyHolds.has(characterId)) {
      copyHolds.set(characterId, holdSlotsSettling(characterId));
    }
    for (const index of indexes.slice(cleared)) {
      const original = before?.slots.find((s) => s.index === index);
      if (original) patchCachedSlot(queryClient, characterId, index, original);
    }
    const next = new Map(editingSlots.get());
    const left = new Set(next.get(characterId));
    for (const index of indexes) left.delete(index);
    if (left.size) next.set(characterId, left);
    else next.delete(characterId);
    editingSlots.set(next);
    if (left.size) {
      release();
    } else {
      const unlock = copyHolds.get(characterId);
      copyHolds.delete(characterId);
      if (failure?.reauth) release();
      else void rereadInGameSlots(queryClient, characterId, Date.now(), { lockCopies: !!unlock }).finally(release);
      unlock?.();
    }
  }
}

export const clearInGameSlots = (request: SlotEdits) => editSlots(request);

export function customizeInGameSlot(queryClient: QueryClient, characterId: string, choice: InGameSlotChoice) {
  const { loadoutIndex, ...labels } = choice;
  return editSlots({ queryClient, characterId, indexes: [loadoutIndex] }, labels);
}

/**
 * Return the settled snapshot outcome for an apply: uses the server-side snapshot result
 * from the stream when present (stream reauth is already handled in `apply-client.ts`),
 * or falls back to the standalone snapshot route (handling its reauth via `handleSessionExpired`).
 */
export async function settleSnapshot(
  outcome: Pick<ApplyOutcome, "snapshot" | "cancelRequested" | "verificationError" | "unknown" | "cancelled">,
  characterId: string,
  choice: InGameSlotChoice,
  queryClient: QueryClient,
): Promise<SlotActionResult> {
  if (outcome.snapshot) {
    // Even a refused streamed snapshot counts toward Bungie's action gap.
    editGap.mark();
    return outcome.snapshot;
  }
  if (outcome.cancelRequested || outcome.cancelled || outcome.verificationError || outcome.unknown) {
    return { ok: false, error: outcome.verificationError ?? "Save stopped", reauth: false };
  }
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
  // A caller can supply a one-shot iterator. Keep the pieces for the slot preview too.
  const ownedPieces = [...apply.armory];
  const outcome = await applySavedLoadout({ ...apply, armory: ownedPieces, queryClient, snapshot: choice });
  recordSlotWrite(apply.character.id);
  if (!outcome) return null;
  // Stopped from the progress card or lost connection (already reported); leave the slot alone.
  if (outcome.cancelled || outcome.unknown) return outcome;

  const slot = `in-game loadout ${choice.loadoutIndex + 1}`;
  if (!fullyApplied(outcome)) {
    toast.warning(
      "Not saved in-game",
      outcome.verificationError ?? `The loadout didn't fully apply, so ${slot} was left as it was`,
    );
    return outcome;
  }

  const snapshot = await settleSnapshot(outcome, apply.character.id, choice, queryClient);
  if (!snapshot.ok) {
    toast.error(`Couldn't save to ${slot}`, snapshot.error);
    return outcome;
  }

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
  const [skipped, ...rest] = outcome.plan.skipped;
  if (skipped === undefined) toast.success(`Saved to ${slot}`);
  else toast.warning(`Saved to ${slot} with parts left out`, rest.length ? `${skipped} +${rest.length} more` : skipped);
  return outcome;
}
