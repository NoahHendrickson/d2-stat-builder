// Smart moves (DIM's name): when a move can't happen as asked, the other moves that
// make it work, in order. A full slot sends its least wanted item to the vault; a full
// vault sends one of its items to a character with room; an equipped item gets a
// replacement equipped first; equipping an exotic swaps out another equipped exotic.
// Planned against a simulated inventory (the moves laid over it one by one), so each
// step is checked against the state the steps before it leave behind.
import { TIER_EXOTIC } from "../armory/stats";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import type { Annotations, ItemTag } from "./annotations";
import type { InventoryItem, ManagerCharacter, ManagerInventory } from "./build";
import {
  CHARACTER_SLOTS,
  MOVABLE_BUCKETS,
  applySteps,
  characterName,
  locate,
  moveProblem,
  type Landing,
  type Place,
} from "./moves";
import { ANY_CLASS, BUCKETS } from "./buckets";

export interface MoveStep {
  item: InventoryItem;
  place: Place;
  to: Landing;
  /** The worn item this one is equipped in place of, so that one can leave. */
  replaces?: InventoryItem;
}

export type SmartPlan = { ok: true; steps: MoveStep[] } | { ok: false; problem: string };

export interface SmartContext {
  annotations: Annotations;
  /** Items the player moved themselves lately; moved out of the way only as a last resort. */
  recent?: ReadonlySet<string>;
  /** Items never moved to make room (a bulk move's items already placed). */
  pinned?: ReadonlySet<string>;
  /** A character never used to take vault items (farming keeps its slots open). */
  spare?: string;
  /** Saved set pieces may go to the vault only after ordinary spares, and stay there. */
  finished?: ReadonlySet<string>;
  /**
   * Gathering a loadout's or set's gear: every item it uses, so none of them stands in for
   * a worn one. Anything else may, locked or not, from wherever it is (see `standIns`).
   */
  reserved?: ReadonlySet<string>;
}

const WEAPON_BUCKETS = new Set<number>([BUCKETS.kinetic, BUCKETS.energy, BUCKETS.power]);
const ARMOR_BUCKETS = new Set<number>([
  BUCKETS.helmet,
  BUCKETS.arms,
  BUCKETS.chest,
  BUCKETS.legs,
  BUCKETS.classItem,
]);

/** Lower goes to the vault first: junk and fuel before untagged, favorites last. */
const TAG_KEEPNESS: Record<ItemTag | "none", number> = {
  junk: 0,
  infuse: 1,
  archive: 2,
  none: 3,
  keep: 5,
  favorite: 6,
};

class PlanError extends Error {}

/**
 * How much `c` wants to keep `item` in its inventory; the lowest goes to the vault
 * first. Gear another class can't use leaves first, then junk before fuel before
 * untagged before keepers, items the player just moved last; lower rarity, then lower
 * power, break ties.
 */
export function keepScore(item: InventoryItem, c: ManagerCharacter, ctx: SmartContext): number {
  const tag = item.instanceId ? ctx.annotations[item.instanceId]?.tag : undefined;
  return (
    (usableBy(item, c) ? 1_000_000 : 0) +
    (ctx.recent?.has(item.key) ? 500_000 : 0) +
    TAG_KEEPNESS[tag ?? "none"] * 100_000 +
    item.tierType * 10_000 +
    (item.power ?? 0)
  );
}

export const usableBy = (item: InventoryItem, c: ManagerCharacter) =>
  item.classType === ANY_CLASS || item.classType === c.classType;

const exoticGroup = (bucket: number) =>
  WEAPON_BUCKETS.has(bucket) ? WEAPON_BUCKETS : ARMOR_BUCKETS.has(bucket) ? ARMOR_BUCKETS : undefined;

/** The other exotic `c` has equipped in `bucket`'s group (weapons or armor), if any. */
function equippedExoticBesides(c: ManagerCharacter, bucket: number): InventoryItem | undefined {
  const group = exoticGroup(bucket);
  if (!group) return undefined;
  for (const b of group) {
    if (b === bucket) continue;
    const eq = c.equipped[b];
    if (eq?.tierType === TIER_EXOTIC) return eq;
  }
  return undefined;
}

export function planSmartMove(
  inventory: ManagerInventory,
  item: InventoryItem,
  place: Place,
  to: Landing,
  ctx: SmartContext,
): SmartPlan {
  // Nothing smart to do: the move works as asked (Bungie refuses a second equipped
  // exotic, which moveProblem doesn't check).
  const direct = moveProblem(inventory, item, place, to);
  const targetChar =
    to.kind === "character" ? inventory.characters.find((c) => c.id === to.characterId) : undefined;
  const exoticClash =
    to.kind === "character" &&
    to.equipped &&
    item.tierType === TIER_EXOTIC &&
    targetChar !== undefined &&
    equippedExoticBesides(targetChar, item.bucketHash) !== undefined;
  // A postmaster item is pulled onto its owner first, wherever it's headed; moveProblem
  // only checks the destination, so a full slot on the owner needs step 2 below.
  const owner =
    place.kind === "postmaster" ? inventory.characters.find((c) => c.id === place.characterId) : undefined;
  const ownerFull =
    owner !== undefined &&
    MOVABLE_BUCKETS.has(item.bucketHash) &&
    Boolean(item.instanceId) &&
    (owner.inventory[item.bucketHash]?.length ?? 0) >= CHARACTER_SLOTS;
  if (direct === null && !exoticClash && !ownerFull) return { ok: true, steps: [{ item, place, to }] };
  if (direct === "Already there") return { ok: false, problem: direct };

  let sim = inventory;
  const steps: MoveStep[] = [];
  const busy = new Set<string>([item.key]);
  const tagOf = (i: InventoryItem) => (i.instanceId ? ctx.annotations[i.instanceId]?.tag : undefined);

  const character = (id: string) => sim.characters.find((c) => c.id === id)!;
  const vaultFree = () => (sim.vaultCapacity ?? Infinity) - sim.vaultCount;
  const push = (step: MoveStep) => {
    const problem = moveProblem(sim, step.item, step.place, step.to);
    if (problem) throw new PlanError(problem);
    steps.push(step);
    busy.add(step.item.key);
    sim = applySteps(sim, [step]);
  };
  const where = (i: InventoryItem): Place => locate(sim, i.key)!.place;
  const transferable = (i: InventoryItem) =>
    !busy.has(i.key) && Boolean(i.instanceId) && !(i.transferStatus & NOT_TRANSFERRABLE);
  const movable = (i: InventoryItem) => transferable(i) && !ctx.pinned?.has(i.key);

  /** Send vault items to characters with room until the vault has `needed` free slots. */
  const makeVaultSpace = (needed: number, avoid: { characterId: string; bucket: number }[]) => {
    while (vaultFree() < needed) {
      let best: { item: InventoryItem; c: ManagerCharacter; score: number } | undefined;
      for (const [bucketKey, list] of Object.entries(sim.vault)) {
        for (const candidate of list) {
          if (!movable(candidate) || ctx.finished?.has(candidate.key) || !MOVABLE_BUCKETS.has(candidate.bucketHash)) continue;
          for (const c of sim.characters) {
            if (c.id === ctx.spare) continue;
            // A rotating Postmaster pull still has to land on its owner before it can leave.
            if (ctx.finished && c.id === owner?.id && candidate.bucketHash === item.bucketHash) continue;
            if (avoid.some((a) => a.characterId === c.id && a.bucket === candidate.bucketHash)) continue;
            const used = c.inventory[candidate.bucketHash]?.length ?? 0;
            if (used >= CHARACTER_SLOTS) continue;
            // Items the character can use and the player wants to keep go first; then
            // the emptiest slot.
            const score =
              (usableBy(candidate, c) ? 100 : 0) +
              TAG_KEEPNESS[tagOf(candidate) ?? "none"] * 10 +
              (CHARACTER_SLOTS - used);
            if (!best || score > best.score) best = { item: candidate, c, score };
          }
        }
        void bucketKey;
      }
      if (!best) throw new PlanError("Vault is full and no character has room to take something out of it");
      push({ item: best.item, place: { kind: "vault" }, to: { kind: "character", characterId: best.c.id } });
    }
  };

  /** Free one unequipped slot in `bucket` on `c` by sending its least wanted item to the vault. */
  const makeSlotSpace = (c: ManagerCharacter, bucket: number) => {
    if ((character(c.id).inventory[bucket]?.length ?? 0) < CHARACTER_SLOTS) return;
    const candidates = (character(c.id).inventory[bucket] ?? []).filter(movable);
    if (candidates.length === 0) {
      throw new PlanError(`No room on your ${characterName(c)} and nothing there can be moved out`);
    }
    const ordinary = candidates.filter(i => !ctx.finished?.has(i.key));
    const evict = (ordinary.length ? ordinary : candidates).reduce((a, b) => (keepScore(b, c, ctx) < keepScore(a, c, ctx) ? b : a));
    makeVaultSpace(1, [{ characterId: c.id, bucket }]);
    push({ item: evict, place: where(evict), to: { kind: "vault" } });
  };

  /**
   * What could be equipped in `bucket` on `c` in place of what's there, best group first:
   * an item it carries, else one from the vault. Gathering gear (`ctx.reserved`) looks
   * harder: unlocked before locked, exotics last, and then another character's inventory.
   * Equipping or fetching an item leaves its lock alone.
   */
  const standIns = (c: ManagerCharacter, bucket: number): InventoryItem[][] => {
    const carried = character(c.id).inventory[bucket] ?? [];
    const vault = sim.vault[bucket] ?? [];
    if (!ctx.reserved) return [carried, vault];
    const elsewhere = sim.characters.flatMap((o) => (o.id === c.id ? [] : (o.inventory[bucket] ?? [])));
    const grades = (places: InventoryItem[][]) =>
      [false, true].flatMap((exotic) => [false, true].flatMap((locked) =>
        places.map((list) => list.filter((i) => (i.tierType === TIER_EXOTIC) === exotic && i.locked === locked))));
    // A full slot has no space to fetch into, so anything it carries comes before that.
    return carried.length < CHARACTER_SLOTS
      ? grades([carried, vault, elsewhere])
      : [...grades([carried]), ...grades([vault, elsewhere])];
  };

  /**
   * Equip something else in `bucket` on `c` (so what's there can leave). `exoticOk` is
   * false when another slot keeps an exotic equipped, or when this slot is being cleared
   * for an exotic that's about to be equipped elsewhere (`exoticIncoming`).
   */
  const equipReplacement = (c: ManagerCharacter, bucket: number, exoticIncoming = false) => {
    const current = character(c.id).equipped[bucket];
    const exoticOk = !exoticIncoming && !equippedExoticBesides(character(c.id), bucket);
    const free = (i: InventoryItem) => (ctx.reserved ? transferable(i) && !ctx.reserved.has(i.key) : movable(i));
    const fits = (i: InventoryItem) => free(i) && usableBy(i, c) && (exoticOk || i.tierType !== TIER_EXOTIC);
    const better = (a: InventoryItem, b: InventoryItem) => {
      const sameType = (i: InventoryItem) => (i.typeName === current?.typeName ? 1 : 0);
      const junk = (i: InventoryItem) => (tagOf(i) === "junk" ? 1 : 0);
      return junk(a) - junk(b) || sameType(b) - sameType(a) || (b.power ?? 0) - (a.power ?? 0);
    };
    const replacement = standIns(c, bucket).map((group) => group.filter(fits)).find((group) => group.length)?.sort(better)[0];
    if (!replacement) throw new PlanError(`Nothing else to equip in that slot on your ${characterName(c)}`);
    const from = where(replacement);
    if (from.kind !== "character" || from.characterId !== c.id) {
      busy.add(replacement.key);
      makeSlotSpace(c, bucket);
      if (from.kind === "character") makeVaultSpace(1, [{ characterId: c.id, bucket }]);
      push({ item: replacement, place: from, to: { kind: "character", characterId: c.id } });
    }
    push({
      item: replacement,
      ...(current && { replaces: current }),
      place: where(replacement),
      to: { kind: "character", characterId: c.id, equipped: true },
    });
  };

  try {
    let from = place;
    const bucket = item.bucketHash;
    const staysOn = (id: string) => to.kind === "character" && to.characterId === id;

    // 1. Equipped: equip something else there first (unless it's only changing slot state).
    if (from.kind === "character" && from.equipped) {
      if (staysOn(from.characterId) && to.kind === "character" && to.equipped) {
        return { ok: false, problem: "Already there" };
      }
      equipReplacement(character(from.characterId), bucket);
      from = where(item);
    }

    // 2. Postmaster: the pull lands on its owner, which needs a free slot.
    if (from.kind === "postmaster" && MOVABLE_BUCKETS.has(bucket) && item.instanceId) {
      const owner = character(from.characterId);
      if ((owner.inventory[bucket]?.length ?? 0) >= CHARACTER_SLOTS) makeSlotSpace(owner, bucket);
    }

    // 3. Room on the target character, and in the vault for every hop through it.
    const target = to.kind === "character" ? character(to.characterId) : undefined;
    const arriving =
      target !== undefined && !(from.kind === "character" && from.characterId === target.id);
    if (target && arriving && MOVABLE_BUCKETS.has(bucket)) makeSlotSpace(target, bucket);
    const hops =
      from.kind !== "vault" &&
      (to.kind === "vault" ||
        (to.kind === "character" && "characterId" in from && from.characterId !== to.characterId));
    if (hops) {
      makeVaultSpace(1, target ? [{ characterId: target.id, bucket }] : []);
    }

    // 4. Equipping an exotic: take off the exotic equipped in another slot.
    if (target && to.kind === "character" && to.equipped && item.tierType === TIER_EXOTIC) {
      const other = equippedExoticBesides(character(target.id), bucket);
      if (other) equipReplacement(character(target.id), other.bucketHash, true);
    }

    const finalFrom = where(item);
    const problem = moveProblem(sim, item, finalFrom, to);
    if (problem) return { ok: false, problem };
    return { ok: true, steps: [...steps, { item, place: finalFrom, to }] };
  } catch (err) {
    if (err instanceof PlanError) return { ok: false, problem: err.message };
    throw err;
  }
}
