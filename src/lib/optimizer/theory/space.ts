/**
 * The target-independent half of the search: every distinct sum of a build's five rolls,
 * built once per archetype list + owned inventory + exotic and cached by the worker.
 */
import type { ArmorArchetype } from "../../armory/archetypes";
import { t5RollStats, t5Rolls } from "../../armory/t5-rolls";
import { NUM_SLOTS, NUM_STATS, UNIT } from "./feasibility";
import type { OwnedRoll, TheoryExotic, TheoryRoll } from "./types";

/** Bits per stat in a packed sum (five pieces reach at most 30 units). */
const PACK_BITS = 5;
/** Ways to make a sum (exotic roll + the rest) tried when looking for owned pieces. */
const MAX_WAYS = 400;

/** Every (archetype, tertiary) roll. */
export function theoryRolls(archetypes: ArmorArchetype[]): TheoryRoll[] {
  return t5Rolls(archetypes).map(({ archetype, tertiary }) => ({
    archetype: archetype.name,
    primary: archetype.primary,
    secondary: archetype.secondary,
    tertiary,
  }));
}

/** A roll's masterworked stats, in units. */
export function rollUnits(r: TheoryRoll): number[] {
  return t5RollStats(r.primary, r.secondary, r.tertiary).map((v) => v / UNIT);
}

const pack = (units: number[]): number => {
  let key = 0;
  for (let s = NUM_STATS - 1; s >= 0; s--) key = key * (1 << PACK_BITS) + units[s];
  return key;
};

/**
 * Packed stat sums (non-negative, 30 bits) mapped to a small count, kept in insertion
 * order: `keys[i]` and `counts[i]` for i < size. An open-addressed table of indices into
 * them finds a key; it hashes with the HIGH bits of a multiplicative hash, since the low
 * bits of a product depend only on the low bits of the key and sums differing only in
 * their last stats would otherwise pile into one probe run.
 */
class SumTable {
  keys: Int32Array;
  counts: Uint8Array;
  size = 0;
  /** Index into keys/counts, or −1 for an empty slot. Kept at most half full. */
  private slots: Int32Array;
  private shift: number;

  constructor(expected: number) {
    let bits = 4;
    while (1 << bits < expected * 2) bits++;
    this.slots = new Int32Array(1 << bits).fill(-1);
    this.shift = 32 - bits;
    this.keys = new Int32Array(1 << (bits - 1));
    this.counts = new Uint8Array(1 << (bits - 1));
  }

  private home(key: number): number {
    return Math.imul(key, 0x9e3779b1) >>> this.shift;
  }

  has(key: number): boolean {
    if (key < 0) return false;
    const { slots, keys } = this;
    const mask = slots.length - 1;
    for (let h = this.home(key); ; h = (h + 1) & mask) {
      const at = slots[h];
      if (at === -1) return false;
      if (keys[at] === key) return true;
    }
  }

  /** Add `key` with `count`, or raise its count to `count` if that's more. */
  setMax(key: number, count: number): void {
    if (this.size === this.keys.length) this.grow();
    const { slots, keys, counts } = this;
    const mask = slots.length - 1;
    for (let h = this.home(key); ; h = (h + 1) & mask) {
      const at = slots[h];
      if (at === -1) {
        slots[h] = this.size;
        keys[this.size] = key;
        counts[this.size] = count;
        this.size++;
        return;
      }
      if (keys[at] === key) {
        if (count > counts[at]) counts[at] = count;
        return;
      }
    }
  }

  private grow(): void {
    const bits = 33 - this.shift;
    this.slots = new Int32Array(1 << bits).fill(-1);
    this.shift = 32 - bits;
    const keys = new Int32Array(1 << (bits - 1));
    keys.set(this.keys);
    this.keys = keys;
    const counts = new Uint8Array(1 << (bits - 1));
    counts.set(this.counts);
    this.counts = counts;
    const mask = this.slots.length - 1;
    for (let i = 0; i < this.size; i++) {
      let h = this.home(keys[i]);
      while (this.slots[h] !== -1) h = (h + 1) & mask;
      this.slots[h] = i;
    }
  }
}

/** The largest table a step pre-sizes for (the full 5-roll space is ~600k sums). */
const MAX_PRESIZE = 1 << 21;

/**
 * Every sum of one more roll: each sum in `from` plus each of `addKeys`, keeping per sum
 * the most owned pieces (`addOwned[c]` is 1 when roll c is owned in this slot; null when
 * the owned count doesn't matter).
 */
function extendSums(from: SumTable, addKeys: ArrayLike<number>, addOwned: Uint8Array | null): SumTable {
  const next = new SumTable(Math.min(MAX_PRESIZE, Math.max(64, from.size * 8)));
  const n = addKeys.length;
  for (let i = 0; i < from.size; i++) {
    const key = from.keys[i];
    const count = from.counts[i];
    for (let c = 0; c < n; c++) {
      next.setMax(key + addKeys[c], addOwned ? count + addOwned[c] : 0);
    }
  }
  return next;
}

export interface KeySet {
  has(key: number): boolean;
}

/**
 * Every distinct sum of the build's five rolls, with the most pieces of it an owned piece
 * could fill (slots distinct, tuned stat and sets ignored — an upper bound the recipe step
 * makes exact).
 */
export interface TheorySpace {
  rolls: TheoryRoll[];
  rollKeys: number[];
  /** Distinct packed sums of k rolls (any rolls), k = 0..4 — to rebuild a sum's rolls. */
  partial: KeySet[];
  count: number;
  /** count × 6 units per stat. */
  units: Uint8Array;
  ownedBound: Uint8Array;
  /** Per slot, the owned legendaries there: one per (roll, tuned stat, set). */
  ownedBySlot: { roll: number; tuned: number; setHash?: number; instanceId: string }[][];
  /** The exotic's slot, the rolls it can take, and owned copies by roll. */
  exotic: { slot: number; rolls: number[]; owned: Map<number, string> } | null;
}

export function buildTheorySpace(
  archetypes: ArmorArchetype[],
  owned: OwnedRoll[],
  exotic: Pick<TheoryExotic, "slot" | "rolls" | "owned"> | null = null,
): TheorySpace {
  const rolls = theoryRolls(archetypes);
  const rollKeys = rolls.map((r) => pack(rollUnits(r)));
  const rollIndex = new Map(rolls.map((r, i) => [`${r.archetype}:${r.tertiary}`, i]));
  const indexOf = (r: { archetype: string; tertiary: number }) =>
    rollIndex.get(`${r.archetype}:${r.tertiary}`);
  const allRolls = rolls.map((_, i) => i);

  // The exotic's slot holds only the exotic; owned legendaries there can't be used.
  let exoticSpace: TheorySpace["exotic"] = null;
  if (exotic) {
    const allowed = exotic.rolls
      ? [...new Set(exotic.rolls.flatMap((r) => indexOf(r) ?? []))]
      : allRolls;
    const ownedCopies = new Map<number, string>();
    for (const o of exotic.owned) {
      const roll = indexOf(o);
      if (roll !== undefined && allowed.includes(roll) && !ownedCopies.has(roll)) {
        ownedCopies.set(roll, o.instanceId);
      }
    }
    exoticSpace = { slot: exotic.slot, rolls: allowed, owned: ownedCopies };
  }

  const ownedBySlot = Array.from(
    { length: NUM_SLOTS },
    () => [] as TheorySpace["ownedBySlot"][number],
  );
  const seen = new Set<string>();
  for (const o of owned) {
    const roll = indexOf(o);
    if (roll === undefined || o.slot < 0 || o.slot >= NUM_SLOTS) continue;
    if (o.slot === exoticSpace?.slot) continue;
    const id = `${o.slot}:${roll}:${o.tuned}:${o.setHash ?? 0}`;
    if (seen.has(id)) continue;
    seen.add(id);
    ownedBySlot[o.slot].push({ roll, tuned: o.tuned, setHash: o.setHash, instanceId: o.instanceId });
  }
  const ownedFlags = ownedBySlot.map((list, slot) => {
    const flags = new Uint8Array(rolls.length);
    if (slot === exoticSpace?.slot) {
      for (const r of exoticSpace.owned.keys()) flags[r] = 1;
    } else {
      for (const o of list) flags[o.roll] = 1;
    }
    return flags;
  });

  // Slot by slot: the sums reachable so far, each with the most owned pieces in it.
  let level = new SumTable(1);
  level.setMax(0, 0);
  // Sums of k rolls in any order, for rebuilding a sum's rolls. While every slot takes
  // every roll (no exotic, or one that rolls anything), the first k slots' sums ARE those.
  const partial: SumTable[] = [level];
  const everyRollEverywhere = !exoticSpace || exoticSpace.rolls.length === rolls.length;
  for (let slot = 0; slot < NUM_SLOTS; slot++) {
    const choices = slot === exoticSpace?.slot ? exoticSpace.rolls : allRolls;
    level = extendSums(
      level,
      choices.map((r) => rollKeys[r]),
      Uint8Array.from(choices, (r) => ownedFlags[slot][r]),
    );
    if (everyRollEverywhere && slot + 1 < NUM_SLOTS) partial.push(level);
  }
  if (!everyRollEverywhere) {
    for (let k = 1; k < NUM_SLOTS; k++) partial.push(extendSums(partial[k - 1], rollKeys, null));
  }

  const count = level.size;
  const units = new Uint8Array(count * NUM_STATS);
  const ownedBound = level.counts.slice(0, count);
  const mask = (1 << PACK_BITS) - 1;
  for (let i = 0; i < count; i++) {
    let k = level.keys[i];
    const base = i * NUM_STATS;
    for (let s = 0; s < NUM_STATS; s++) {
      units[base + s] = k & mask;
      k >>>= PACK_BITS;
    }
  }
  return {
    rolls,
    rollKeys,
    partial,
    count,
    units,
    ownedBound,
    ownedBySlot,
    exotic: exoticSpace,
  };
}

/**
 * One way to make a sum: the exotic's roll (if the build has one, with the owned copy of
 * it, if any) and the other rolls (roll indices).
 */
export interface Way {
  exotic: { roll: number; ownedId?: string } | null;
  legs: number[];
}

/** The ways to make a sum, up to MAX_WAYS of them. */
export function waysToMake(units: number[], space: TheorySpace): Way[] {
  const target = pack(units);
  const found: Way[] = [];
  const stack: number[] = [];
  let exotic: Way["exotic"] = null;
  const walk = (rem: number, left: number, from: number) => {
    if (found.length >= MAX_WAYS) return;
    if (left === 0) {
      if (rem === 0) found.push({ exotic, legs: [...stack] });
      return;
    }
    for (let r = from; r < space.rolls.length; r++) {
      // A component that went negative borrows from the next, but every real k-roll sum
      // totals 18k units and a borrow adds 31, so such a key is never in the set.
      const next = rem - space.rollKeys[r];
      if (!space.partial[left - 1].has(next)) continue;
      stack.push(r);
      walk(next, left - 1, r);
      stack.pop();
    }
  };
  if (space.exotic) {
    for (const roll of space.exotic.rolls) {
      const rem = target - space.rollKeys[roll];
      if (!space.partial[NUM_SLOTS - 1].has(rem)) continue;
      exotic = { roll, ownedId: space.exotic.owned.get(roll) };
      walk(rem, NUM_SLOTS - 1, 0);
    }
  } else {
    walk(target, NUM_SLOTS, 0);
  }
  return found;
}
