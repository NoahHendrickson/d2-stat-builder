// In-game loadout slots (profile component 206) and the fixed name / icon / colour
// lists Bungie lets a slot be labelled with. Shared by the /api/bungie/ingame-loadouts
// route and the save dialog, so it must stay free of server-only imports.
import type { DestinyLoadoutComponent } from "bungie-api-ts/destiny2";
import { isBungieId, isUint32 } from "./ids";

/** One piece of gear saved in a slot. */
export interface InGameLoadoutItem {
  itemInstanceId: string;
  /** Absent when the item is no longer in the inventory (dismantled since it was saved). */
  itemHash?: number;
  /**
   * Socket index → the plug the slot puts there (mods, aspects, fragments, abilities).
   * Sockets the slot leaves as they are are absent. Missing on responses cached before
   * plugs were sent.
   */
  plugs?: Record<number, number>;
}

/** One in-game loadout slot on a character. */
export interface InGameLoadoutSlot {
  /** Zero-based; the game shows it as slot `index + 1`. */
  index: number;
  nameHash: number;
  iconHash: number;
  colorHash: number;
  /** What the slot holds now, in the game's own order — the preview of what a save replaces. */
  items: InGameLoadoutItem[];
  /** Nothing saved here yet (its identifiers are placeholders). */
  empty: boolean;
}

/** Whether two reads show exactly the same slot: its labels, items and their plugs. */
export const sameInGameSlot = (a: InGameLoadoutSlot, b: InGameLoadoutSlot): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** The labels a slot can carry — Bungie's lists; there are no free-text names. */
export interface InGameLoadoutIdentifiers {
  names: { hash: number; name: string }[];
  /** Relative Bungie image paths. */
  icons: { hash: number; path: string }[];
  colors: { hash: number; path: string }[];
}

export interface InGameLoadoutsResponse {
  /** Only the slots this character has unlocked. */
  slots: InGameLoadoutSlot[];
  identifiers: InGameLoadoutIdentifiers;
  /** When Bungie built the profile these came from (epoch ms), to tell a stale read. */
  mintedAt?: number;
  /** Server UTC clock when this response was returned (epoch ms), avoiding browser clock skew. */
  serverNow?: number;
}

export interface SlotIdentifiers {
  nameHash: number;
  iconHash: number;
  colorHash: number;
}

/** Which in-game slot to save into, and what to label it. */
export interface InGameSlotChoice extends SlotIdentifiers {
  loadoutIndex: number;
}

/** Result of one in-game loadout slot mutation (snapshot, relabel, clear, equip). */
export type SlotActionResult =
  | { ok: true }
  | {
      ok: false;
      error: string;
      reauth: boolean;
      /** Bungie's PlatformErrorCode, when it answered with one. */
      code?: number;
      /** The write may have landed. */
      unknown?: boolean;
      /** Refused, and the next write would be too (see `WriteFailure`). */
      blocked?: boolean;
    };

export const LOADOUT_REAUTH_MESSAGE = "Bungie needs you to sign in again";

/** Every piece equipped and every planned plug socketed — safe to snapshot into a slot. */
export function isFullyApplied({
  equip,
  plugs,
  cancelled,
  unknown,
  verificationError,
}: {
  equip: readonly { ok: boolean }[];
  plugs: readonly { ok: boolean }[];
  cancelled?: boolean;
  unknown?: boolean;
  verificationError?: string;
}): boolean {
  return !cancelled && !unknown && !verificationError && equip.every((r) => r.ok) && plugs.every((r) => r.ok);
}

/** Which slot on which character an action targets. */
export interface SlotRequest {
  characterId: string;
  loadoutIndex: number;
}

export interface SnapshotRequest extends SlotIdentifiers, SlotRequest {}

/** Bungie asks for at least a second between loadout actions (snapshot, clear, equip, relabel). */
export const LOADOUT_ACTION_GAP_MS = 1000;

/** Generous: the game has 10 slots per character today (DestinyLoadoutConstantsDefinition). */
const MAX_LOADOUT_INDEX = 31;

/** The plug hash a loadout uses for "leave this socket as it is" (DIM's UNSET_PLUG_HASH). */
export const UNSET_PLUG_HASH = 2166136261;

/** `plugItemHashes` is in socket order; keep only the sockets the slot actually sets. */
function slotPlugs(plugItemHashes: readonly number[] | undefined): Record<number, number> {
  const out: Record<number, number> = {};
  (plugItemHashes ?? []).forEach((hash, i) => {
    if (hash && hash !== UNSET_PLUG_HASH) out[i] = hash;
  });
  return out;
}

/**
 * Bungie sends an unfilled slot as items with instance id 0 (or none at all); those
 * are dropped. `hashOf` resolves an instance id to its item hash from the inventory.
 */
export function toSlots(
  loadouts: readonly DestinyLoadoutComponent[],
  hashOf: (itemInstanceId: string) => number | undefined,
): InGameLoadoutSlot[] {
  return loadouts.map((l, index) => {
    const items = (l.items ?? [])
      .map((i) => ({ id: String(i.itemInstanceId ?? "0"), plugs: slotPlugs(i.plugItemHashes) }))
      .filter(({ id }) => id !== "0")
      .map(({ id, plugs }): InGameLoadoutItem => {
        const itemHash = hashOf(id);
        return {
          itemInstanceId: id,
          ...(itemHash === undefined ? {} : { itemHash }),
          ...(Object.keys(plugs).length > 0 ? { plugs } : {}),
        };
      });
    return {
      index,
      nameHash: l.nameHash,
      iconHash: l.iconHash,
      colorHash: l.colorHash,
      items,
      empty: items.length === 0,
    };
  });
}

/**
 * What a slot is labelled with unless the user picks otherwise: a filled slot keeps
 * its own identifiers (replacing the gear shouldn't rename it), an empty one — or one
 * whose identifier Bungie has since retired — gets the first of each list.
 */
export function defaultIdentifiers(
  slot: InGameLoadoutSlot | undefined,
  { names, icons, colors }: InGameLoadoutIdentifiers,
): SlotIdentifiers | undefined {
  if (!names.length || !icons.length || !colors.length) return undefined;
  const keep = (list: { hash: number }[], hash: number | undefined) =>
    slot && !slot.empty && list.some((d) => d.hash === hash) ? (hash as number) : list[0].hash;
  return {
    nameHash: keep(names, slot?.nameHash),
    iconHash: keep(icons, slot?.iconHash),
    colorHash: keep(colors, slot?.colorHash),
  };
}

/**
 * What an activity set labels a slot with when applied: the `chosen` identifiers, except
 * any Bungie has since retired, which fall back to the slot's default.
 */
export function slotLabelsInSet(
  slot: InGameLoadoutSlot | undefined,
  chosen: SlotIdentifiers | undefined,
  identifiers: InGameLoadoutIdentifiers,
): SlotIdentifiers | undefined {
  const defaults = defaultIdentifiers(slot, identifiers);
  if (!defaults || !chosen) return defaults;
  const pick = (list: { hash: number }[], key: keyof SlotIdentifiers) =>
    list.some((d) => d.hash === chosen[key]) ? chosen[key] : defaults[key];
  return {
    nameHash: pick(identifiers.names, "nameHash"),
    iconHash: pick(identifiers.icons, "iconHash"),
    colorHash: pick(identifiers.colors, "colorHash"),
  };
}

/**
 * How a slot reads inside an activity set. One the set leaves alone shows as empty,
 * whatever the game holds there. One it fills shows the emblem it will have once applied:
 * what the set chose for it, else its own, else the first of each list for a slot that's
 * empty today.
 */
export function slotAppearanceInSet(
  slot: InGameLoadoutSlot,
  inSet: boolean,
  identifiers: InGameLoadoutIdentifiers,
  chosen?: SlotIdentifiers,
): InGameLoadoutSlot {
  if (!inSet) return { ...slot, empty: true };
  if (!slot.empty && !chosen) return slot;
  const labels = slotLabelsInSet(slot, chosen, identifiers);
  return labels ? { ...slot, ...labels, empty: false } : slot;
}

/** Validate a client-supplied slot (the clear request); null if malformed. */
export function parseSlotRequest(body: unknown): SlotRequest | null {
  const b = body as Partial<SlotRequest> | null;
  if (!b || typeof b !== "object" || !isBungieId(b.characterId)) return null;
  if (
    !Number.isInteger(b.loadoutIndex) ||
    (b.loadoutIndex as number) < 0 ||
    (b.loadoutIndex as number) > MAX_LOADOUT_INDEX
  )
    return null;
  return { characterId: b.characterId, loadoutIndex: b.loadoutIndex as number };
}

/** A name, icon and colour; undefined unless all three are valid hashes. */
export function parseSlotIdentifiers(v: unknown): SlotIdentifiers | undefined {
  const b = v as Partial<SlotIdentifiers> | null;
  if (!b || typeof b !== "object") return undefined;
  if (!isUint32(b.nameHash) || !isUint32(b.iconHash) || !isUint32(b.colorHash)) return undefined;
  return { nameHash: b.nameHash, iconHash: b.iconHash, colorHash: b.colorHash };
}

/** Validate a client-supplied snapshot request; null if malformed. */
export function parseSnapshotRequest(body: unknown): SnapshotRequest | null {
  const slot = parseSlotRequest(body);
  const labels = parseSlotIdentifiers(body);
  return slot && labels ? { ...slot, ...labels } : null;
}
