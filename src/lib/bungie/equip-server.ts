// Server half of moving / equipping / socketing gear, shared by /api/bungie/equip and
// /api/bungie/apply-loadout. Everything here runs with the user's own OAuth token, so
// Bungie enforces ownership; our job is sequencing, spacing, and readable errors.
import { spotFor } from "../loadouts/known-moves";
import { SINGLE_APPLY, type ApplyPolicy } from "../loadouts/apply-policy";
import type { HttpClient } from "bungie-api-ts/http";
import {
  equipItems,
  getCharacter,
  getItem,
  insertSocketPlugFree,
  pullFromPostmaster,
  transferItem,
  type BungieMembershipType,
  type DestinyComponentType,
  type DestinyItemChangeResponse,
  type DestinyItemComponent,
} from "bungie-api-ts/destiny2";
import { BungieHttpError } from "./http";
import type { SlotActionResult } from "./ingame-loadouts";
import { isRefusal, writeFailure, type WriteFailure } from "./refusals";
import {
  createPacer,
  isThrottled,
  withThrottleRetry,
} from "./throttle";
import {
  EQUIP_SLOT_BUCKETS,
  MAX_SPARES_PER_ITEM,
  pickLiveSpares,
  planEquipBatches,
  planTransfers,
  stateFromItem,
  type EquipItemState,
  type SpareItems,
  type TransferAction,
} from "./equip-plan";
import type { LiveItem, PlannedPlug } from "../loadouts/apply-targets";

/** Bungie asks for ≥100ms start-to-start between item actions; stay slightly above it. */
export const ACTION_SPACING_MS = 110;
/**
 * …and ≥500ms start-to-start between socket-plug actions (a throttle retry restarts it).
 * Bungie answers inserts slowly (often ~2 s) when busy, so a slow answer counts toward
 * the gap with no extra rest while healthy; hitting a throttle engages a short rest.
 */
export const PLUG_SPACING_MS = 520;
/** Rest after each healthy plug answer (0 ms, matching DIM's arrival-rate limiter). */
export const PLUG_REST_MS = 0;
/** Adaptive post-response rest engaged for the rest of the apply after a throttle retry. */
export const PLUG_THROTTLED_REST_MS = 200;

const SUCCESS = 1;

/** Friendly text for the PlatformErrorCodes an equip realistically returns. */
const EQUIP_MESSAGES: Record<number, string> = {
  1623: "Item not found — your inventory may be stale, refresh your gear",
  1640: "That item can't be equipped right now",
  1641: "Only one exotic can be equipped at a time",
  1642: "No room on that character — free up inventory space",
  // Every throttle, not just DestinyThrottledByGameServer.
  1672: "Moved, but Bungie is limiting equips — apply again in a moment",
};

export const equipFailure = (err: unknown): WriteFailure => writeFailure(err, "equip", EQUIP_MESSAGES);
/** A piece's own refusal inside an EquipItems answer. */
const receiptError = (status: number) => new BungieHttpError(200, `Equip failed (code ${status})`, status);

/** DestinyNoRoomInDestination — the target bucket (character slot or vault) is full. */
const NO_ROOM = 1642;
/** DestinyItemNotFound — it isn't where we said it was. */
const ITEM_NOT_FOUND = 1623;
/** DestinyItemNotTransferrable. */
const NOT_TRANSFERRABLE_CODE = 1660;

/** Friendly text for the PlatformErrorCodes a vault↔character transfer realistically returns. */
const TRANSFER_MESSAGES: Record<number, string> = {
  1623: "Item not found — your inventory may be stale, refresh your gear", // DestinyItemNotFound
  1656: "Equipped on another character — equip something else on them first", // DestinyCannotPerformActionOnEquippedItem
  1660: "That item can't be transferred", // DestinyItemNotTransferrable
};
const VAULT_FULL_MESSAGE = "Vault is full — free up vault space";
const CHARACTER_FULL_MESSAGE = "No room on that character — free up inventory space";

export const transferFailure = (err: unknown, toVault: boolean): WriteFailure =>
  writeFailure(err, "move items", {
    ...TRANSFER_MESSAGES,
    [NO_ROOM]: toVault ? VAULT_FULL_MESSAGE : CHARACTER_FULL_MESSAGE,
  });

/** A failed pull leaves the piece in the postmaster; say so, since that's where to look. */
function pullMessage(message: string): string {
  if (message === CHARACTER_FULL_MESSAGE) return "Stuck in the postmaster — no room on that character to pull it";
  if (message === VAULT_FULL_MESSAGE) return "Stuck in the postmaster — vault is full, so nothing could make room";
  return `Stuck in the postmaster: ${message}`;
}

/**
 * Friendly text for the PlatformErrorCodes a plug insert realistically returns
 * (values per bungie-api-ts `PlatformErrorCodes`).
 */
const PLUG_MESSAGES: Record<number, string> = {
  1623: "Item not found — refresh your gear", // DestinyItemNotFound
  1663: "Bungie won't allow that change on this item right now — try it in-game", // DestinyItemActionForbidden
  1676: "That mod or cosmetic can't go in that socket (or there isn't enough armor energy)", // DestinyFailedPlugInsertionRules
  1677: "Socket not found — refresh your gear", // DestinySocketNotFound
  1678: "Socket is locked — unlock it in-game first (e.g. a fragment slot)", // DestinySocketActionNotAllowed
  1680: "You don't own that mod or cosmetic (or it isn't unlocked this season)", // DestinyPlugItemNotAvailable
};
/** A plug left over when `insertPlugs` hits its deadline. */
const OUT_OF_TIME_MESSAGE = "Not attempted — the apply ran out of time. Apply again to finish";
/** DestinySocketAlreadyHasPlug — the plug is already there, which is what we wanted. */
const SOCKET_ALREADY_HAS_PLUG = 1679;

export interface ItemResult extends Partial<WriteFailure> {
  itemInstanceId: string;
  ok: boolean;
  /** Instance ids of pieces vaulted off the target character to make room for this one. */
  vaulted?: string[];
  /** Not equipped, but it did reach the target character's inventory. */
  staged?: true;
  landed?: { location: "vault" | "inventory"; characterId?: string };
}

export interface PlugRequest {
  itemInstanceId: string;
  socketIndex: number;
  plugItemHash: number;
}

export interface PlugResult extends PlugRequest, Partial<WriteFailure> {
  ok: boolean;
}

/** POST /api/bungie/apply-loadout response. */
export interface ApplyResponse {
  equip: ItemResult[];
  plugs: PlugResult[];
}

/** One line of the apply-loadout NDJSON stream. */
export type ApplyStreamEvent =
  | { type: "item-start"; itemInstanceId: string }
  /** The item reached the character and waits for the others. `item-start` comes again when it's equipped. */
  | { type: "item-staged"; itemInstanceId: string }
  | { type: "item"; result: ItemResult }
  /**
   * Sent before any insert: what the server will insert, planned from the items' live
   * sockets, and which target plugs are already in place. Replaces the client's guess. Sent
   * again, whole, if the plan changes while it runs (a repair, or fragments after aspects).
   */
  | { type: "plugs-planned"; plugs: PlannedPlug[]; inPlace: PlugRequest[]; kept?: PlannedPlug[] }
  | { type: "plug-start"; plug: PlugRequest }
  | { type: "plug"; result: PlugResult }
  /** Sent right before the server waits and calls SnapshotLoadout for the requested slot. */
  | { type: "snapshot-start"; loadoutIndex: number }
  | {
      type: "done";
      verificationError?: string;
      equip: ItemResult[];
      plugs: PlugResult[];
      /** Final live sockets/energy per targeted item, so multi-slot runs stay in sync without re-reading the profile. */
      items?: Record<string, LiveItem>;
      /** Present when the request asked the server to snapshot the slot once the apply landed. */
      snapshot?: SlotActionResult;
    }
  /** The user stopped the apply; nothing after this event ran. */
  | { type: "cancelled" }
  | { type: "error"; error: string; reauth?: boolean };

export type EquipProgressEvent = Extract<ApplyStreamEvent, { type: "item-start" | "item-staged" | "item" }>;

export type PlugProgressEvent =
  | { phase: "start"; plug: PlugRequest }
  | { phase: "result"; result: PlugResult };

/** Thrown at a `shouldStop` checkpoint once the user has cancelled the apply. */
export class ApplyCancelledError extends Error {
  constructor() {
    super("Apply cancelled");
    this.name = "ApplyCancelledError";
  }
}

/** Asked between Bungie calls; true stops the run with an ApplyCancelledError. */
export type StopCheck = () => Promise<boolean>;

async function checkpoint(shouldStop: StopCheck | undefined) {
  if (shouldStop && (await shouldStop())) throw new ApplyCancelledError();
}

/** Equipped items can't be transferred — give that case a clear message up front. */
function transferBlockReason(item: EquipItemState, targetId: string): string | null {
  if (item.location === "equipped" && item.characterId !== targetId) {
    return "Equipped on another character — equip something else on them first";
  }
  return null;
}

/**
 * Make-room spares for one staged item: the client's list first, then — once — the
 * character's live inventory. At most MAX_SPARES_PER_ITEM tries across both; `close()`
 * ends it early (after a full vault nothing else will fit either). `tried` is shared
 * across items, so no piece is offered twice in one request.
 */
function spareSource(
  client: EquipItemState[],
  live: (limit: number) => Promise<EquipItemState[]>,
  tried: Set<string>,
) {
  const queue = [...client];
  let budget = MAX_SPARES_PER_ITEM;
  let refilled = false;
  return {
    async next(): Promise<EquipItemState | undefined> {
      while (budget > 0) {
        const spare = queue.shift();
        if (!spare) {
          if (refilled) return undefined;
          refilled = true;
          // All of them: one that can't move after all gives its try back.
          queue.push(...(await live(Infinity)));
          continue;
        }
        if (tried.has(spare.itemInstanceId)) continue;
        tried.add(spare.itemInstanceId);
        budget--;
        return spare;
      }
      return undefined;
    },
    /** The last spare wasn't there to move, so it shouldn't count as a try. */
    refund() {
      budget++;
    },
    close() {
      budget = 0;
    },
  };
}

/**
 * Stage every item on `characterId` (vault hops as needed), then bulk-equip them
 * (or stop after staging when `mode` is "move"). A Bungie 401 is re-thrown so the
 * route can clear the session; every other failure becomes a per-item result.
 */
export async function stageAndEquip({
  http,
  membershipType,
  membershipId,
  characterId,
  items,
  spares,
  mode = "equip",
  policy = SINGLE_APPLY,
  alreadyWorn,
  onProgress,
  shouldStop,
  confirmStop,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  /** Destiny membership id — reads the character's live inventory when spares run out. */
  membershipId: string;
  characterId: string;
  items: EquipItemState[];
  /** Per staged item: same-slot pieces on the character we may vault to make room. */
  spares?: SpareItems;
  mode?: "move" | "equip";
  policy?: ApplyPolicy;
  /**
   * Live-verified ids already equipped on `characterId` (from concurrent GetItem reads),
   * and which ids those reads can answer for. An item that both the client and Bungie show
   * as already equipped on this character skips re-equipping. Only read when there may be
   * one, and only the equips that have to follow it wait.
   */
  alreadyWorn?: { ids: ReadonlySet<string>; read: () => Promise<ReadonlySet<string>> };
  onProgress?: (event: EquipProgressEvent) => void;
  /** Checked before each item, and between hops when the policy requires it. */
  shouldStop?: StopCheck;
  /** Awaited cancel check right before `EquipItems` (defaults to `shouldStop`). */
  confirmStop?: StopCheck;
}): Promise<ItemResult[]> {
  const failed = new Map<string, WriteFailure>();
  const ambiguous = (err: unknown) => policy.abortOnAmbiguous && !isRefusal(err);
  /** A piece whose answer was lost ends a set. A single apply just reports it as failed. */
  const itemFailure = ({ unknown, ...why }: WriteFailure): WriteFailure =>
    policy.abortOnAmbiguous && unknown ? { ...why, unknown } : why;
  /** Staged item → spares vaulted to make room for it. */
  const vaulted = new Map<string, string[]>();
  const started = new Set<string>();
  const emitted = new Set<string>();
  const start = (id: string) => {
    if (started.has(id)) return;
    started.add(id);
    onProgress?.({ type: "item-start", itemInstanceId: id });
  };
  const emitResult = (result: ItemResult) => {
    if (emitted.has(result.itemInstanceId)) return;
    emitted.add(result.itemInstanceId);
    onProgress?.({ type: "item", result });
  };

  for (const item of items) {
    const reason = transferBlockReason(item, characterId);
    if (reason) {
      failed.set(item.itemInstanceId, { message: reason });
      start(item.itemInstanceId);
      emitResult({ itemInstanceId: item.itemInstanceId, ok: false, message: reason });
    }
  }

  /**
   * Each item's route to the target, in planTransfers' order (it lists one item's hops
   * together). Staged one item at a time, paced start-to-start per Bungie's 100ms limit.
   */
  const routes = new Map<string, TransferAction[]>();
  for (const action of planTransfers(items.filter((i) => !failed.has(i.itemInstanceId)), characterId)) {
    routes.set(action.itemId, [...(routes.get(action.itemId) ?? []), action]);
  }
  /** Where the client says each item is. */
  const states = new Map(items.map((i) => [i.itemInstanceId, i]));
  const relocated = new Set<string>();
  /**
   * The page that sent a single apply can be minutes old, and the player may have moved an
   * item in-game since. Once Bungie says one isn't where we thought, read where it is now
   * (one GetItem, once per item) and go from there. A set stages its gear from a fresh
   * read, so it doesn't.
   */
  const canRelocate = (id: string) => !policy.intent && states.has(id) && !relocated.has(id);
  const relocate = async (id: string): Promise<EquipItemState | undefined> => {
    if (!canRelocate(id)) return undefined;
    relocated.add(id);
    try {
      const res = await withThrottleRetry(() => getItem(http, {
        destinyMembershipId: membershipId,
        membershipType,
        itemInstanceId: id,
        components: [300, 307] as DestinyComponentType[], // ItemInstances, ItemCommonData
      }));
      return stateFromItem(res.Response, states.get(id)!);
    } catch (err) {
      if (err instanceof BungieHttpError && err.status === 401) throw err;
      return undefined;
    }
  };
  const pacer = createPacer(ACTION_SPACING_MS);
  const transfer = (action: TransferAction) =>
    pacer.run(async () => {
      if (policy.checkBetweenHops) await checkpoint(shouldStop);
      const base = {
        itemReferenceHash: action.itemReferenceHash,
        stackSize: 1,
        itemId: action.itemId,
        characterId: action.characterId,
        membershipType,
      };
      return action.pull
        ? pullFromPostmaster(http, base)
        : transferItem(http, { ...base, transferToVault: action.transferToVault });
    });
  const isNoRoom = (err: unknown) => err instanceof BungieHttpError && err.code === NO_ROOM;

  const slotOf = new Map(items.map((i) => [i.itemInstanceId, i.slot]));
  /** Staged items plus every spare we've tried to vault — never offered again. */
  const tried = new Set([...(policy.intent?.reserved ?? []), ...items.map((i) => i.itemInstanceId)]);
  const landings = new Map<string, ItemResult["landed"]>();
  /**
   * A character's unequipped inventory, read on the first slot the client's spares can't
   * clear there and shared by later ones. Usually the target; a postmaster pull onto
   * another character reads that one. A failed read isn't kept, so the next slot retries.
   */
  const liveInventory = new Map<string, DestinyItemComponent[]>();
  const liveSpares = async (
    itemId: string,
    onCharacter: string,
    limit: number,
  ): Promise<EquipItemState[]> => {
    const slot = slotOf.get(itemId);
    if (!slot) return [];
    let inventory = liveInventory.get(onCharacter);
    if (!inventory) {
      try {
        const res = await getCharacter(http, {
          destinyMembershipId: membershipId,
          membershipType,
          characterId: onCharacter,
          components: [201 as DestinyComponentType], // CharacterInventories
        });
        inventory = res.Response?.inventory?.data?.items ?? [];
        liveInventory.set(onCharacter, inventory);
      } catch (err) {
        if (err instanceof BungieHttpError && err.status === 401) throw err;
        return [];
      }
    }
    return pickLiveSpares(inventory, EQUIP_SLOT_BUCKETS[slot], onCharacter, tried, limit);
  };

  /** Attach the spares vaulted for this item — on failures too, so nothing moves unreported. */
  const withVaulted = (result: ItemResult): ItemResult => {
    const landed = landings.get(result.itemInstanceId);
    if (!result.ok && !result.staged && landed) result = { ...result, landed };
    const ids = vaulted.get(result.itemInstanceId);
    return ids ? { ...result, vaulted: ids } : result;
  };

  /** The hops to reach the target, from where an item is now; undefined with why when it can't go. */
  const hopsFrom = (now: EquipItemState): TransferAction[] | string =>
    transferBlockReason(now, characterId) ?? planTransfers([now], characterId);
  const staged = (id: string) => {
    if (mode !== "equip") return;
    started.delete(id); // It starts again when it's equipped.
    onProgress?.({ type: "item-staged", itemInstanceId: id });
  };

  /**
   * One hop. A hop onto the target can hit a full bucket (9 unequipped per slot): vault a
   * same-slot spare (see spareSource) and retry, until the spares run out. A spare Bungie
   * won't move (e.g. it turned out to be untransferable) is skipped for the next one; a
   * full vault (or any other error on the piece itself) ends the attempt. Hops into the
   * vault never make room. The client's spares sit on the target, so a pull onto another
   * character makes room from that character's live inventory alone. `missing`: Bungie
   * couldn't find the item.
   */
  const hop = async (action: TransferAction): Promise<{ failure?: WriteFailure; missing?: boolean }> => {
    const source = action.transferToVault
      ? undefined
      : spareSource(
          action.characterId === characterId ? (spares?.[action.itemId] ?? []) : [],
          (limit) => liveSpares(action.itemId, action.characterId, limit),
          tried,
        );
    for (;;) {
      let failure: WriteFailure;
      try {
        await transfer(action);
        landings.set(action.itemId, spotFor(action.transferToVault
          ? { kind: "vault" } : { kind: "character", characterId: action.characterId }));
        return {};
      } catch (err) {
        if (err instanceof BungieHttpError && err.status === 401) throw err;
        if (ambiguous(err)) throw err;
        failure = itemFailure(transferFailure(err, action.transferToVault));
        if (err instanceof BungieHttpError && err.code === ITEM_NOT_FOUND) return { failure, missing: true };
        if (!source || !isNoRoom(err)) return { failure };
      }
      let madeRoom = false;
      while (!madeRoom) {
        const spare = await source.next();
        if (!spare) break;
        try {
          await transfer({
            itemId: spare.itemInstanceId,
            itemReferenceHash: spare.itemHash,
            transferToVault: true,
            characterId: action.characterId,
          });
          madeRoom = true;
          vaulted.set(action.itemId, [...(vaulted.get(action.itemId) ?? []), spare.itemInstanceId]);
        } catch (err) {
          if (err instanceof BungieHttpError && err.status === 401) throw err;
          if (ambiguous(err)) throw err;
          failure = itemFailure(transferFailure(err, true));
          if (isNoRoom(err)) {
            source.close();
          } else {
            failure.message = `Couldn't make room: ${failure.message}`;
            // A stale entry in the client's list, or one that can't move after all; it
            // mustn't use up the tries.
            if (err instanceof BungieHttpError && (err.code === ITEM_NOT_FOUND || err.code === NOT_TRANSFERRABLE_CODE)) {
              source.refund();
            }
          }
        }
      }
      if (!madeRoom) return { failure };
    }
  };

  /**
   * Bring one item to the target along `route`. When Bungie can't find it, follow a new
   * route from where it is now instead. True once it's there.
   */
  const stageItem = async (id: string, route: TransferAction[]): Promise<boolean> => {
    let rest = route;
    while (rest.length) {
      if (policy.allOrNothing && failed.size) return false;
      const [action, ...next] = rest;
      if (!started.has(id)) await checkpoint(shouldStop);
      start(id);
      const { failure, missing } = await hop(action);
      if (!failure) {
        rest = next;
        continue;
      }
      const now = missing ? await relocate(id) : undefined;
      const hops = now && hopsFrom(now);
      if (Array.isArray(hops)) {
        rest = hops;
        continue;
      }
      const why = typeof hops === "string" ? { message: hops } : failure;
      if (action.pull) why.message = pullMessage(why.message);
      failed.set(id, why);
      emitResult(withVaulted({ itemInstanceId: id, ok: false, ...why }));
      return false;
    }
    staged(id);
    return true;
  };
  for (const [id, route] of routes) {
    if (policy.allOrNothing && failed.size) break;
    await stageItem(id, route);
  }

  const stagedIds = items.map((i) => i.itemInstanceId).filter((id) => !failed.has(id));
  const results: ItemResult[] = [];
  if (policy.allOrNothing && failed.size) {
    for (const id of stagedIds) failed.set(id, { message: "Skipped after a required transfer failed" });
  } else if (mode === "move") {
    for (const id of stagedIds) {
      start(id);
      const result = withVaulted({ itemInstanceId: id, ok: true });
      results.push(result);
      emitResult(result);
    }
  } else if (stagedIds.length > 0) {
    /** Equips Bungie couldn't find on the character, held back until `relocate` says where they went. */
    const misplaced = new Map<string, WriteFailure>();
    const collect = async (ids: string[]) => {
      if (ids.length === 0) return;
      await checkpoint(confirmStop ?? shouldStop);
      for (const id of ids) start(id);
      let res;
      try {
        res = await pacer.run(async () => {
          if (policy.checkBetweenHops) await checkpoint(shouldStop);
          return equipItems(http, { itemIds: ids, characterId, membershipType });
        });
      } catch (err) {
        // A batch-level error (a throttle that outlasted the retries, an activity
        // lock) fails each piece in it, keeping the spares already vaulted for them.
        if (err instanceof BungieHttpError && err.status === 401) throw err;
        if (ambiguous(err)) throw err;
        const failure = itemFailure(equipFailure(err));
        for (const id of ids) {
          const result = withVaulted({ itemInstanceId: id, ok: false, ...failure, staged: true });
          results.push(result);
          emitResult(result);
        }
        return;
      }
      for (const id of ids) {
        const receipts = res.Response?.equipResults?.filter(r => r.itemInstanceId === id) ?? [];
        if (receipts.length !== 1 || !Number.isInteger(receipts[0].equipStatus)) {
          const result = withVaulted({ itemInstanceId: id, ok: false, unknown: true, message: "Missing or conflicting equip result" });
          results.push(result);
          emitResult(result);
          continue;
        }
        const r = receipts[0];
        const ok = r.equipStatus === SUCCESS;
        const failure = ok ? undefined : itemFailure(equipFailure(receiptError(r.equipStatus)));
        if (failure && r.equipStatus === ITEM_NOT_FOUND && canRelocate(id)) {
          misplaced.set(id, failure);
          continue;
        }
        const result = withVaulted({ itemInstanceId: r.itemInstanceId, ok, ...(failure ? { ...failure, staged: true as const } : {}) });
        results.push(result);
        emitResult(result);
      }
    };
    // Legendaries first so a currently equipped exotic in another slot comes off
    // before the loadout's exotic is equipped (Bungie 1641 otherwise).
    const { first, second } = planEquipBatches(stagedIds, items);
    const left = (ids: string[]) => ids.filter((id) => !emitted.has(id) && !misplaced.has(id));
    /** Bring each misplaced one over from where it is now, then equip them together. */
    const recover = async () => {
      const found: string[] = [];
      for (const [id, failure] of [...misplaced]) {
        misplaced.delete(id);
        const now = await relocate(id);
        const hops = now && hopsFrom(now);
        if (!hops || typeof hops === "string") {
          // Bungie said it isn't on the character, so it isn't reported as staged there.
          const reported = withVaulted({ itemInstanceId: id, ok: false, ...(typeof hops === "string" ? { message: hops } : failure) });
          results.push(reported);
          emitResult(reported);
          continue;
        }
        await checkpoint(shouldStop);
        if (await stageItem(id, hops)) found.push(id);
      }
      await collect(found);
    };
    const maybeWorn = new Set(items
      .filter((i) => i.location === "equipped" && i.characterId === characterId &&
        alreadyWorn?.ids.has(i.itemInstanceId) && !routes.has(i.itemInstanceId))
      .map((i) => i.itemInstanceId));
    if (alreadyWorn && stagedIds.some((id) => maybeWorn.has(id))) {
      // The reads take seconds, so legendaries that can't be worn yet go on meanwhile.
      // An all-or-nothing set keeps its one legendary batch.
      const ahead = policy.allOrNothing ? [] : first.filter((id) => !maybeWorn.has(id));
      if (!ahead.length) await checkpoint(confirmStop ?? shouldStop);
      await collect(ahead);
      const worn = await alreadyWorn.read();
      for (const id of left(stagedIds)) {
        if (!maybeWorn.has(id) || !worn.has(id)) continue;
        start(id);
        const result = withVaulted({ itemInstanceId: id, ok: true });
        results.push(result);
        emitResult(result);
      }
    }
    await collect(left(first));
    // A legendary may be what takes the old exotic off, so it goes on before the exotics.
    await recover();
    if (policy.allOrNothing && results.some(r => !r.ok)) {
      for (const id of left(second)) failed.set(id, { message: "Skipped exotic after a required equip failed" });
    } else {
      await collect(left(second));
      await recover();
    }
  }
  for (const [itemInstanceId, failure] of failed) {
    const result = withVaulted({ itemInstanceId, ok: false, ...failure });
    results.push(result);
    emitResult(result);
  }
  return results;
}

export interface PlugInserterOptions {
  http: HttpClient;
  membershipType: BungieMembershipType;
  characterId: string;
  /** Checked before each insert. */
  shouldStop?: StopCheck;
  /**
   * Epoch ms after which no new insert starts, so the caller can still report every
   * plug before its own time limit instead of being cut off mid-list.
   */
  deadline?: number;
}

/** One insert's outcome, before anyone checks that the plug stayed in. */
export type PlugAttempt =
  | {
      ok: true;
      /** Bungie answered "already has that plug" (1679): it is in place. */
      alreadyThere?: true;
      /** The item after the insert, when Bungie says. */
      response?: DestinyItemChangeResponse;
    }
  /** No `code` when the insert never went out. */
  | ({ ok: false } & WriteFailure);

/**
 * One insert at a time, spaced per PLUG_SPACING_MS / PLUG_REST_MS across every call (the
 * character must be in orbit, a social space, or offline). "Free" inserts cover armor
 * mods, tuning, artifice, and subclass fragments without Advanced Write Actions. A 401
 * is re-thrown; other errors become a failed attempt. After a refusal every insert
 * would get (in an activity, Bungie down), or once `deadline` passes, later calls fail
 * without going out. `onStart` runs just before the insert is sent (or reported not sent).
 */
export function plugInserter({ http, membershipType, characterId, shouldStop, deadline }: PlugInserterOptions) {
  /** Set once the rest can't run (in an activity, out of time): why. */
  let skip: WriteFailure | undefined;
  const pacer = createPacer(PLUG_SPACING_MS);
  let restMs = PLUG_REST_MS;
  return async (plug: PlugRequest, onStart?: () => void): Promise<PlugAttempt> => {
    if (!skip) {
      await pacer.wait(restMs);
      if (deadline !== undefined && Date.now() >= deadline) skip = { message: OUT_OF_TIME_MESSAGE };
    }
    if (skip) {
      onStart?.();
      return { ok: false, ...skip };
    }
    await checkpoint(shouldStop);
    onStart?.();
    try {
      let tries = 0;
      const res = await withThrottleRetry(async () => {
        if (tries++ > 0) {
          restMs = PLUG_THROTTLED_REST_MS;
          await checkpoint(shouldStop);
          if (deadline !== undefined && Date.now() >= deadline) return null;
        }
        pacer.stamp();
        return insertSocketPlugFree(http, {
          plug: {
            socketIndex: plug.socketIndex,
            socketArrayType: 0, // DestinySocketArrayType.Default
            plugItemHash: plug.plugItemHash,
          },
          itemId: plug.itemInstanceId,
          characterId,
          membershipType,
        });
      });
      if (res === null) return { ok: false, message: OUT_OF_TIME_MESSAGE };
      return { ok: true, response: res?.Response };
    } catch (err) {
      if (err instanceof BungieHttpError && err.status === 401) throw err;
      if (err instanceof ApplyCancelledError) throw err;
      if (err instanceof BungieHttpError && err.code === SOCKET_ALREADY_HAS_PLUG) return { ok: true, alreadyThere: true };
      const failure = writeFailure(err, "change mods or cosmetics", PLUG_MESSAGES);
      // A throttle passes, so a single apply still tries the next one.
      if (failure.blocked && !isThrottled(err)) skip = { message: failure.message, blocked: true };
      return { ok: false, ...failure };
    } finally {
      pacer.markEnd();
    }
  };
}

/** Insert plugs one at a time (see `plugInserter`), reporting each as it answers. */
export async function insertPlugs({
  plugs,
  onProgress,
  ...options
}: PlugInserterOptions & {
  plugs: PlugRequest[];
  onProgress?: (event: PlugProgressEvent) => void;
}): Promise<PlugResult[]> {
  const insert = plugInserter(options);
  const results: PlugResult[] = [];
  for (const plug of plugs) {
    const attempt = await insert(plug, () => onProgress?.({ phase: "start", plug }));
    const result: PlugResult = attempt.ok
      ? { ...plug, ok: true }
      : { ...plug, ...attempt };
    results.push(result);
    onProgress?.({ phase: "result", result });
  }
  return results;
}
