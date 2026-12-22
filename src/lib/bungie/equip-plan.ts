import type { DestinyItemResponse } from "bungie-api-ts/destiny2";
import {
  ITEM_LOCATION_INVENTORY,
  ITEM_LOCATION_POSTMASTER,
  ITEM_LOCATION_VAULT,
  ITEM_STATE_LOCKED,
  NOT_TRANSFERRABLE,
} from "./item-state";
import type { ArmorLocation } from "@/lib/armory/normalize";
import { ARMOR_SLOTS, SLOT_BUCKETS, type ArmorSlot } from "@/lib/armory/stats";
import { WEAPON_SLOTS, WEAPON_SLOT_BUCKETS, type WeaponSlot } from "@/lib/armory/weapons";

/** A slot the equip flow can make room in: an armor slot or a weapon slot. */
export type EquipSlot = ArmorSlot | WeaponSlot;
export const EQUIP_SLOTS: readonly EquipSlot[] = [...ARMOR_SLOTS, ...WEAPON_SLOTS];
/** Slot → its character inventory bucket hash. */
export const EQUIP_SLOT_BUCKETS: Record<EquipSlot, number> = {
  ...SLOT_BUCKETS,
  ...WEAPON_SLOT_BUCKETS,
};

/** What the client knows about a piece's whereabouts when it asks to equip. */
export interface EquipItemState {
  itemInstanceId: string;
  itemHash: number;
  location: ArmorLocation;
  characterId?: string;
  /**
   * Exotic armor or weapon. EquipItems rejects a new exotic (1641) while another of its
   * kind is still on a different slot, so we equip legendaries first to swap that one off.
   */
  isExotic?: boolean;
  /**
   * Armor or weapon slot. Lets the server look in the character's live inventory for a
   * piece to vault when the client's spares run out (see pickLiveSpares). Absent for the
   * subclass.
   */
  slot?: EquipSlot;
  /**
   * In `characterId`'s postmaster. It reports as inventory, but TransferItem and
   * EquipItems can't touch it until it's pulled onto that character.
   */
  postmaster?: boolean;
}

/**
 * One TransferItem call: move `itemId` to/from the vault for `characterId`. With `pull`,
 * a PullFromPostmaster onto `characterId` instead (`transferToVault` is false: like a
 * hop from the vault, it lands on the character and can hit a full slot).
 */
export interface TransferAction {
  itemId: string;
  itemReferenceHash: number;
  transferToVault: boolean;
  characterId: string;
  pull?: true;
}

/**
 * The ordered TransferItem calls that stage every piece on the target character.
 * Bungie only moves items vault↔character, so: already on the target → nothing;
 * in the vault → one hop; on another character → two hops through the vault. A
 * postmaster piece is first pulled onto the character whose postmaster holds it.
 *
 * A piece *equipped* on another character can't be transferred at all (Bungie
 * rejects moving equipped items) — planning it anyway lets the per-item error
 * from Bungie surface with a clear message rather than silently skipping.
 */
export function planTransfers(
  items: EquipItemState[],
  targetCharacterId: string,
): TransferAction[] {
  const actions: TransferAction[] = [];
  // A withdrawal makes space for a cross-character transfer through a full vault.
  for (const item of [...items].sort((a, b) => Number(b.location === "vault") - Number(a.location === "vault"))) {
    const base = { itemId: item.itemInstanceId, itemReferenceHash: item.itemHash };
    if (item.postmaster && item.characterId) {
      actions.push({ ...base, transferToVault: false, characterId: item.characterId, pull: true });
    }
    if (item.characterId === targetCharacterId) continue;
    if (item.location !== "vault" && item.characterId) {
      actions.push({ ...base, transferToVault: true, characterId: item.characterId });
    }
    actions.push({ ...base, transferToVault: false, characterId: targetCharacterId });
  }
  return actions;
}

/**
 * Where a GetItem answer (ItemInstances + ItemCommonData) says an item is now, as the
 * state `before` would have been; undefined when it doesn't say.
 */
export function stateFromItem(
  response: DestinyItemResponse | undefined,
  before: EquipItemState,
): EquipItemState | undefined {
  const owner = response?.characterId;
  const location = response?.item?.data?.location;
  if (location === ITEM_LOCATION_VAULT) return { ...before, location: "vault", characterId: undefined, postmaster: false };
  if (!owner) return undefined;
  if (location === ITEM_LOCATION_POSTMASTER) return { ...before, location: "inventory", characterId: owner, postmaster: true };
  if (location !== ITEM_LOCATION_INVENTORY) return undefined;
  const equipped = response?.instance?.data?.isEquipped;
  return { ...before, location: equipped ? "equipped" : "inventory", characterId: owner, postmaster: false };
}

/**
 * Split staged ids so legendaries (and subclass) go on first, then exotics.
 * EquipItems is not sequential: mixing a new exotic with a still-equipped exotic
 * in another slot returns 1641. The legendary pass unequips that piece when the
 * loadout has a replacement for its slot.
 */
export function planEquipBatches(
  stagedIds: string[],
  items: EquipItemState[],
): { first: string[]; second: string[] } {
  const exotic = new Set(
    items.filter((i) => i.isExotic).map((i) => i.itemInstanceId),
  );
  const first: string[] = [];
  const second: string[] = [];
  for (const id of stagedIds) {
    if (exotic.has(id)) second.push(id);
    else first.push(id);
  }
  return { first, second };
}

/** How many pieces we'll try to vault per slot before giving up on making room. */
export const MAX_SPARES_PER_ITEM = 3;

/**
 * Whether a make-room pick may take locked pieces. The client's plan never does — a lock
 * is the player's "keep this". The server's live fallback takes one as a last resort:
 * vaulting leaves the lock on, and a moved piece beats a failed equip.
 */
export type LockedSpares = "never" | "last-resort";

/**
 * The make-room order both spare pickers share: unlocked before locked (locked dropped
 * entirely under "never"), legendaries before exotics, at most `limit`. Live inventory
 * items carry no tier without the manifest, so on that path exotics aren't held back.
 */
function rankSpares<T extends { locked?: boolean; isExotic?: boolean }>(
  candidates: T[],
  locked: LockedSpares,
  limit: number,
): T[] {
  return candidates
    .filter((c) => locked === "last-resort" || !c.locked)
    .sort(
      (a, b) =>
        Number(!!a.locked) - Number(!!b.locked) || Number(!!a.isExotic) - Number(!!b.isExotic),
    )
    .slice(0, limit);
}

/**
 * Pieces the server may vault to make room, keyed by the staged item they make room
 * for. Bungie caps each armor bucket at 9 unequipped pieces, so a transfer onto a full
 * character fails with DestinyNoRoomInDestination; vaulting one same-slot piece frees it.
 */
export type SpareItems = Record<string, EquipItemState[]>;

interface SparePiece {
  instanceId: string;
  itemHash: number;
  slot: string;
  location: ArmorLocation;
  characterId?: string;
  isExotic: boolean;
  /** Locked in-game — the player's "keep this"; the client never offers it (LockedSpares). */
  locked?: boolean;
  /** In the postmaster — reports as inventory but TransferItem can't move it. */
  postmaster?: boolean;
}

/**
 * For every staged item that needs a hop onto `targetCharacterId`, list the unequipped
 * same-slot pieces already sitting on that character that aren't part of this equip.
 * Locked pieces and postmaster items are never offered. Non-exotics go first so a
 * legendary is vaulted before an exotic. Items we can't find in `pieces` (the subclass,
 * unknown ids) get no spares.
 */
export function planSpares(
  pieces: Iterable<SparePiece>,
  items: EquipItemState[],
  targetCharacterId: string,
  reserved: readonly string[] = [],
): SpareItems {
  const byId = new Map<string, SparePiece>();
  for (const p of pieces) byId.set(p.instanceId, p);
  const staged = new Set([...reserved, ...items.map((i) => i.itemInstanceId)]);
  const spares: SpareItems = {};
  for (const item of items) {
    // A postmaster piece on the target still needs room: the pull lands in its slot.
    if (item.characterId === targetCharacterId && !item.postmaster) continue;
    const piece = byId.get(item.itemInstanceId);
    if (!piece) continue;
    const candidates: SparePiece[] = [];
    for (const p of byId.values()) {
      if (
        p.slot === piece.slot &&
        p.location === "inventory" &&
        p.characterId === targetCharacterId &&
        !p.postmaster &&
        !staged.has(p.instanceId)
      ) {
        candidates.push(p);
      }
    }
    const picked = rankSpares(candidates, "never", MAX_SPARES_PER_ITEM);
    if (picked.length === 0) continue;
    spares[item.itemInstanceId] = picked.map((p) => ({
      itemInstanceId: p.instanceId,
      itemHash: p.itemHash,
      location: p.location,
      characterId: p.characterId,
    }));
  }
  return spares;
}

/** The slice of a live DestinyItemComponent that pickLiveSpares reads. */
interface LiveItem {
  itemHash: number;
  itemInstanceId?: string;
  bucketHash: number;
  state: number;
  transferStatus: number;
}

/**
 * Make-room candidates from the character's live (unequipped) inventory, for when the
 * client's spares ran out. The client's gear list can be minutes old — drops picked up
 * mid-activity aren't in it — and it never offers locked pieces. Here: anything Bungie
 * can transfer out of `bucketHash`, ranked by rankSpares with locked pieces as a last
 * resort. Postmaster items sit in the Lost Items bucket rather than an armor bucket, so
 * the bucket match leaves them out. `exclude` holds staged and already-tried ids.
 */
export function pickLiveSpares(
  items: Iterable<LiveItem>,
  bucketHash: number,
  characterId: string,
  exclude: ReadonlySet<string>,
  limit: number,
): EquipItemState[] {
  const candidates: { itemInstanceId: string; itemHash: number; locked: boolean }[] = [];
  for (const item of items) {
    if (
      item.bucketHash === bucketHash &&
      item.itemInstanceId &&
      !exclude.has(item.itemInstanceId) &&
      !(item.transferStatus & NOT_TRANSFERRABLE)
    ) {
      candidates.push({
        itemInstanceId: item.itemInstanceId,
        itemHash: item.itemHash,
        locked: (item.state & ITEM_STATE_LOCKED) !== 0,
      });
    }
  }
  return rankSpares(candidates, "last-resort", limit).map((item) => ({
    itemInstanceId: item.itemInstanceId,
    itemHash: item.itemHash,
    location: "inventory",
    characterId,
  }));
}
