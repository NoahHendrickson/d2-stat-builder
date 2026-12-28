// Activity sets: saved loadouts assigned to a character's in-game loadout slots, so one
// click saves them all into the game (see activity-set-run.ts). Stored as an
// account-synced setting (settings/keys.ts). Pure — runtime imports stay relative so
// the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import { parseSlotIdentifiers, type SlotIdentifiers } from "../bungie/ingame-loadouts";
import { isObj, type SavedLoadout } from "./types";

/** One in-game slot and the saved loadout that goes into it. */
export interface ActivitySetSlot {
  /** Zero-based in-game slot; the game shows it as `index + 1`. */
  index: number;
  loadoutId: string;
  /** The name, icon and colour to give the slot; without them it keeps its own. */
  labels?: SlotIdentifiers;
}

export interface ActivitySet {
  id: string;
  name: string;
  /** In-game loadouts belong to one character, so a set does too. */
  characterId: string;
  /** Kept so a set still reads "Hunter" if its character is deleted. */
  classType: number;
  /** One entry per assigned slot, in slot order; other slots are left alone. */
  slots: ActivitySetSlot[];
  /** Slots the set keeps empty: applying it deletes what's in them. In order; never also in `slots`. */
  emptySlots?: number[];
}

/** A slot the set does something with: fills with a loadout, or keeps empty. */
export type SetSlot =
  | (ActivitySetSlot & { keptEmpty?: undefined })
  | { index: number; keptEmpty: true; loadoutId?: undefined; labels?: undefined };

export const keptEmptySlots = (set: ActivitySet): readonly number[] => set.emptySlots ?? [];

/** Every slot the set does something with, in slot order. */
export function slotsInOrder(set: ActivitySet): SetSlot[] {
  const empty = keptEmptySlots(set).map((index) => ({ index, keptEmpty: true as const }));
  return [...set.slots, ...empty].sort((a, b) => a.index - b.index);
}

/** What the set does with one slot; undefined when it leaves the slot alone. */
export const slotInSet = (set: ActivitySet, index: number): SetSlot | undefined =>
  slotsInOrder(set).find((s) => s.index === index);

export const MAX_ACTIVITY_SETS = 50;
export const MAX_ACTIVITY_SET_NAME_LENGTH = 60;
/** Generous: the game has 10 slots per character today. */
const MAX_SLOT_INDEX = 31;
const MAX_ID_LENGTH = 64;

const isId = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_ID_LENGTH;

const isSlotIndex = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_SLOT_INDEX;

function parseSlots(v: unknown): ActivitySetSlot[] | null {
  if (!Array.isArray(v)) return null;
  const byIndex = new Map<number, ActivitySetSlot>();
  for (const s of v) {
    if (!isObj(s) || !isSlotIndex(s.index) || !isId(s.loadoutId)) continue;
    const { index } = s;
    const labels = parseSlotIdentifiers(s.labels);
    byIndex.set(index, { index, loadoutId: s.loadoutId, ...(labels && { labels }) });
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** `set` keeping exactly these slots empty, except any it assigns a loadout to. */
function withEmptySlots(set: ActivitySet, indexes: Iterable<number>): ActivitySet {
  const next = { ...set };
  delete next.emptySlots;
  const emptySlots = [...new Set(indexes)]
    .filter((index) => !set.slots.some((s) => s.index === index))
    .sort((a, b) => a - b);
  return emptySlots.length > 0 ? { ...next, emptySlots } : next;
}

function parseActivitySet(v: unknown): ActivitySet | null {
  if (!isObj(v) || !isId(v.id) || !/^\d{1,20}$/.test(String(v.characterId))) return null;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name || name.length > MAX_ACTIVITY_SET_NAME_LENGTH) return null;
  if (!Number.isInteger(v.classType) || (v.classType as number) < 0 || (v.classType as number) > 2)
    return null;
  const slots = parseSlots(v.slots);
  if (!slots) return null;
  return withEmptySlots(
    { id: v.id, name, characterId: String(v.characterId), classType: v.classType as number, slots },
    Array.isArray(v.emptySlots) ? v.emptySlots.filter(isSlotIndex) : [],
  );
}

/** Well-formed sets only, deduped by id, capped. */
export function parseActivitySets(value: unknown[]): ActivitySet[] {
  const seen = new Set<string>();
  const out: ActivitySet[] = [];
  for (const raw of value) {
    const set = parseActivitySet(raw);
    if (!set || seen.has(set.id)) continue;
    seen.add(set.id);
    out.push(set);
  }
  return out.slice(0, MAX_ACTIVITY_SETS);
}

/**
 * `set` with one slot assigned, or left alone when `loadoutId` is undefined; slots stay in
 * order. Swapping the loadout in a slot keeps the labels chosen for it. Either way the
 * set stops keeping the slot empty.
 */
export function withSlotAssignment(
  set: ActivitySet,
  index: number,
  loadoutId: string | undefined,
): ActivitySet {
  const others = set.slots.filter((s) => s.index !== index);
  const current = set.slots.find((s) => s.index === index);
  const slots = (loadoutId ? [...others, { ...current, index, loadoutId }] : others).sort(
    (a, b) => a.index - b.index,
  );
  return withEmptySlots({ ...set, slots }, keptEmptySlots(set).filter((i) => i !== index));
}

/** `set` keeping one slot empty, instead of whatever it had there. */
export function withSlotKeptEmpty(set: ActivitySet, index: number): ActivitySet {
  const cleared = withSlotAssignment(set, index, undefined);
  return withEmptySlots(cleared, [...keptEmptySlots(cleared), index]);
}

/** `set` with the name, icon and colour chosen for one of its slots. */
export function withSlotLabels(set: ActivitySet, index: number, labels: SlotIdentifiers): ActivitySet {
  return { ...set, slots: set.slots.map((s) => (s.index === index ? { ...s, labels } : s)) };
}

/**
 * `set` with the loadout in slot `from` moved to slot `to`. The two swap: whatever the set
 * had in `to` goes to `from` (a slot it keeps empty too), and if it had nothing there
 * `from` is left alone. No other slot changes, so a move never adds slots to re-apply.
 * Each moved loadout keeps the labels it was showing (`shownLabels`), even if it was only
 * borrowing its old slot's own.
 */
export function withSlotMoved(
  set: ActivitySet,
  from: number,
  to: number,
  shownLabels: (slot: ActivitySetSlot) => SlotIdentifiers | undefined,
): ActivitySet {
  if (from === to || !set.slots.some((s) => s.index === from)) return set;
  const slots = set.slots
    .map((s) => {
      if (s.index !== from && s.index !== to) return s;
      const labels = shownLabels(s);
      return { ...s, index: s.index === from ? to : from, ...(labels && { labels }) };
    })
    .sort((a, b) => a.index - b.index);
  return withEmptySlots({ ...set, slots }, keptEmptySlots(set).map((i) => (i === to ? from : i)));
}

/**
 * The sets to list for a character: its own, plus any whose character has left the
 * account (so they can still be found and deleted).
 */
export function activitySetsForCharacter(
  sets: readonly ActivitySet[],
  characterId: string | undefined,
  accountCharacterIds: readonly string[],
): ActivitySet[] {
  return sets.filter(
    (s) => s.characterId === characterId || !accountCharacterIds.includes(s.characterId),
  );
}

/** Whether a working copy of a set matches the saved one; spaces around the name don't count. */
export function sameActivitySet(a: ActivitySet, b: ActivitySet): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    keptEmptySlots(a).join() === keptEmptySlots(b).join() &&
    a.slots.length === b.slots.length &&
    a.slots.every(
      (s, i) =>
        s.index === b.slots[i].index &&
        s.loadoutId === b.slots[i].loadoutId &&
        s.labels?.nameHash === b.slots[i].labels?.nameHash &&
        s.labels?.iconHash === b.slots[i].labels?.iconHash &&
        s.labels?.colorHash === b.slots[i].labels?.colorHash,
    )
  );
}

/** Every loadout some set assigns to a slot. */
export function referencedLoadoutIds(sets: readonly ActivitySet[]): string[] {
  return [...new Set(sets.flatMap((s) => s.slots.map((slot) => slot.loadoutId)))];
}

/** The class a saved loadout is for; an any-class loadout takes its armor's class. */
export function loadoutClassType(
  saved: SavedLoadout,
  pieceMap: ReadonlyMap<string, Pick<ArmorPiece, "classType">>,
): number | undefined {
  const { classType, equipped } = saved.loadout;
  if (classType < 3) return classType;
  for (const ref of equipped) {
    const piece = ref.id ? pieceMap.get(ref.id) : undefined;
    if (piece) return piece.classType;
  }
  return undefined;
}
