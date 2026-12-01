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

/** Fast open-addressed hash table for 30-bit non-negative packed stat keys. */
class IntKeyMap {
  keys: Int32Array;
  vals: Uint8Array;
  /** Dense list of inserted keys, in insertion order, for fast iteration. */
  dense: Int32Array;
  /** Dense values aligned with `dense`. */
  denseVals: Uint8Array;
  size = 0;
  private mask: number;

  constructor(initialCap: number) {
    let cap = 16;
    while (cap < initialCap) cap <<= 1;
    this.keys = new Int32Array(cap).fill(-1);
    this.vals = new Uint8Array(cap);
    this.dense = new Int32Array(cap >> 1);
    this.denseVals = new Uint8Array(cap >> 1);
    this.mask = cap - 1;
  }

  has(key: number): boolean {
    if (key < 0) return false;
    const keys = this.keys;
    const mask = this.mask;
    let h = Math.imul(key, 0x9e3779b1) & mask;
    for (;;) {
      const k = keys[h];
      if (k === key) return true;
      if (k === -1) return false;
      h = (h + 1) & mask;
    }
  }

  /** Insert `key` or raise its stored value to `Math.max(prev, val)`. */
  setMax(key: number, val: number): void {
    // Keep load factor ≤ 0.5 for short probe chains and so `size < cap / 2` matches `dense.length`.
    if (this.size * 2 >= this.keys.length) this.grow();
    const keys = this.keys;
    const vals = this.vals;
    const mask = this.mask;
    let h = Math.imul(key, 0x9e3779b1) & mask;
    for (;;) {
      const k = keys[h];
      if (k === key) {
        if (val > vals[h]) vals[h] = val;
        return;
      }
      if (k === -1) {
        keys[h] = key;
        vals[h] = val;
        this.dense[this.size++] = key;
        return;
      }
      h = (h + 1) & mask;
    }
  }

  /** Read the current value for an existing key (call after all writes to sync denseVals). */
  materializeDenseVals(): void {
    const keys = this.keys;
    const vals = this.vals;
    const dense = this.dense;
    const denseVals = this.denseVals;
    const mask = this.mask;
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const key = dense[i];
      let h = Math.imul(key, 0x9e3779b1) & mask;
      while (keys[h] !== key) h = (h + 1) & mask;
      denseVals[i] = vals[h];
    }
  }

  private grow(): void {
    const oldKeys = this.keys;
    const oldVals = this.vals;
    const newCap = oldKeys.length << 1;
    const newKeys = new Int32Array(newCap).fill(-1);
    const newVals = new Uint8Array(newCap);
    const newMask = newCap - 1;
    for (let i = 0; i < oldKeys.length; i++) {
      const k = oldKeys[i];
      if (k === -1) continue;
      let h = Math.imul(k, 0x9e3779b1) & newMask;
      while (newKeys[h] !== -1) h = (h + 1) & newMask;
      newKeys[h] = k;
      newVals[h] = oldVals[i];
    }
    this.keys = newKeys;
    this.vals = newVals;
    this.mask = newMask;
    const newDense = new Int32Array(newCap);
    newDense.set(this.dense);
    this.dense = newDense;
    const newDenseVals = new Uint8Array(newCap);
    newDenseVals.set(this.denseVals);
    this.denseVals = newDenseVals;
  }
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

  // Sums of k rolls in any order, for rebuilding a sum's rolls.
  const partialMaps: IntKeyMap[] = [];
  const p0 = new IntKeyMap(16);
  p0.setMax(0, 0);
  partialMaps.push(p0);
  const numRolls = rollKeys.length;
  // Build slot-by-slot levels and partial maps; when there is no exotic restriction
  // (or before the exotic slot), the slot level's key set IS partial[slot+1] directly.
  const sameAsPartial = !exoticSpace || exoticSpace.rolls.length === numRolls;

  let level = new IntKeyMap(16);
  level.setMax(0, 0);
  for (let slot = 0; slot < NUM_SLOTS; slot++) {
    const choices = slot === exoticSpace?.slot ? exoticSpace.rolls : allRolls;
    const flags = ownedFlags[slot];
    level.materializeDenseVals();
    const prevDense = level.dense;
    const prevVals = level.denseVals;
    const prevSize = level.size;
    // Pre-size next table to avoid repeated rehashes on large spaces.
    const next = new IntKeyMap(Math.min(2 << 20, Math.max(64, prevSize * 8)));
    const numChoices = choices.length;
    const choiceKeys = new Int32Array(numChoices);
    const choiceOwned = new Uint8Array(numChoices);
    for (let c = 0; c < numChoices; c++) {
      const r = choices[c];
      choiceKeys[c] = rollKeys[r];
      choiceOwned[c] = flags[r];
    }
    for (let i = 0; i < prevSize; i++) {
      const key = prevDense[i];
      const ownedSoFar = prevVals[i];
      for (let c = 0; c < numChoices; c++) {
        next.setMax(key + choiceKeys[c], ownedSoFar + choiceOwned[c]);
      }
    }
    level = next;
    if (sameAsPartial && slot + 1 < NUM_SLOTS) {
      partialMaps.push(level);
    }
  }

  if (!sameAsPartial) {
    for (let k = 1; k < NUM_SLOTS; k++) {
      const prev = partialMaps[k - 1];
      const prevDense = prev.dense;
      const prevSize = prev.size;
      const next = new IntKeyMap(Math.min(2 << 20, Math.max(64, prevSize * 8)));
      for (let i = 0; i < prevSize; i++) {
        const key = prevDense[i];
        for (let r = 0; r < numRolls; r++) {
          next.setMax(key + rollKeys[r], 0);
        }
      }
      partialMaps.push(next);
    }
  }

  level.materializeDenseVals();
  const count = level.size;
  const units = new Uint8Array(count * NUM_STATS);
  const ownedBound = new Uint8Array(count);
  const mask = (1 << PACK_BITS) - 1;
  const finalDense = level.dense;
  const finalVals = level.denseVals;
  for (let i = 0; i < count; i++) {
    let k = finalDense[i];
    const base = i * NUM_STATS;
    for (let s = 0; s < NUM_STATS; s++) {
      units[base + s] = k & mask;
      k >>>= PACK_BITS;
    }
    ownedBound[i] = finalVals[i];
  }
  return {
    rolls,
    rollKeys,
    partial: partialMaps,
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
