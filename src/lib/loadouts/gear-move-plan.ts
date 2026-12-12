// "Move gear": bring a loadout's or an activity set's weapons and armor onto a character,
// equipping nothing. Works out which moves to make and what has to stay behind, with the
// Items page's smart moves. Pure — the run is in gear-move.ts.
import { TIER_EXOTIC } from "../armory/stats";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { listAnd } from "../format-list";
import { planMoves, type PlannedMove } from "../inventory/batch-moves";
import { ANY_CLASS, ARMOR_ROWS, WEAPON_ROWS } from "../inventory/buckets";
import type { InventoryItem, ManagerInventory } from "../inventory/build";
import { CHARACTER_SLOTS, applySteps, characterName, locate } from "../inventory/moves";
import type { MoveStep, SmartContext } from "../inventory/smart-moves";
import type { Manifest } from "../manifest/load";

const GEAR_BUCKETS: ReadonlySet<number> = new Set([...WEAPON_ROWS, ...ARMOR_ROWS].map((r) => r.hash));

/** A weapon or armor piece a loadout names, whether or not it still exists. */
export interface WantedGear {
  /** Absent on a ref that never pointed at a copy of the item (some imported loadouts). */
  instanceId?: string;
  /** Absent when all that's left of the item is its id. */
  name?: string;
}

/** The distinct weapons and armor among `refs`, first mention first. */
export function wantedGear(
  refs: readonly { id?: string; hash?: number }[],
  manifest: Pick<Manifest, "def">,
): WantedGear[] {
  const out = new Map<string, WantedGear>();
  for (const { id, hash } of refs) {
    const key = id ?? `hash:${hash}`;
    if (out.has(key)) continue;
    const def = manifest.def("DestinyInventoryItemDefinition", hash);
    // Subclasses, artifacts and the like stay put. An item with no definition is kept: the
    // plan looks it up by its id.
    if (def && !GEAR_BUCKETS.has(def.inventory?.bucketTypeHash ?? 0)) continue;
    out.set(key, { instanceId: id, name: def?.displayProperties?.name });
  }
  return [...out.values()];
}

/** An item that isn't moved, and why. */
export interface GearLeft {
  name?: string;
  reason: string;
}

export interface GearMovePlan {
  moves: PlannedMove[];
  left: GearLeft[];
}

/**
 * The moves that put as much of `gear` as fits in `characterId`'s inventory. Items already
 * there are skipped. A full slot sends its least wanted item to the vault, but never one of
 * `gear`. Nothing gets equipped, so a piece equipped on another character stays there.
 */
export function planGearMoves(
  inventory: ManagerInventory,
  gear: readonly WantedGear[],
  characterId: string,
  ctx: Pick<SmartContext, "annotations" | "recent">,
  applying = false,
): GearMovePlan {
  const target = inventory.characters.find((c) => c.id === characterId);
  if (!target) return { moves: [], left: gear.map((g) => ({ name: g.name, reason: "Their character is gone" })) };
  const pinned = new Set(gear.flatMap((g) => g.instanceId ?? []));
  const protectedIds = new Set(pinned);
  if (applying) {
    for (const c of inventory.characters) {
      for (const items of Object.values(c.inventory)) for (const i of items) if (i.locked) protectedIds.add(i.key);
    }
  }
  const left: GearLeft[] = [];
  const queue: InventoryItem[] = [];
  for (const { instanceId, name } of gear) {
    const found = instanceId ? locate(inventory, instanceId) : undefined;
    if (!found) {
      left.push({ name, reason: "No longer in your inventory" });
      continue;
    }
    const { item, place } = found;
    if (!GEAR_BUCKETS.has(item.bucketHash)) continue;
    if (place.kind === "character" && place.characterId === characterId) continue;
    if (item.classType !== ANY_CLASS && item.classType !== target.classType) {
      left.push({ name: item.name, reason: `Your ${characterName(target)} can't wear` });
    } else if (place.kind === "character" && place.equipped) {
      const wearer = inventory.characters.find((c) => c.id === place.characterId)!;
      left.push({ name: item.name, reason: `Equipped on your ${characterName(wearer)}` });
    } else {
      if (place.kind !== "postmaster" && item.transferStatus & NOT_TRANSFERRABLE) {
        left.push({ name: item.name, reason: "Cannot transfer" });
      } else queue.push(item);
    }
  }

  const plan = planMoves(
    inventory,
    queue,
    { kind: "character", characterId },
    // A full vault is eased onto the other characters, so the room here goes to the gear.
    { ...ctx, pinned: protectedIds, spare: characterId },
    { easyFirst: true },
  );
  for (const { item, problem } of plan.left) {
    const owner = plan.after.characters.find(c => c.id === characterId)!;
    const carried = owner.inventory;
    const slot = carried[item.bucketHash] ?? [];
    const crowdedOut = slot.length >= CHARACTER_SLOTS && slot.every((i) => pinned.has(i.key));
    // Ten different loadouts can need all nine pockets plus the worn slot.
    // A previewed, non-exotic set item can release the unrelated worn piece.
    const worn = owner.equipped[item.bucketHash];
    if (applying && crowdedOut && worn && !protectedIds.has(worn.key) && !worn.locked) {
      const swap = slot.find(i => i.tierType !== TIER_EXOTIC);
      if (swap) {
        const step: MoveStep = { item: swap, place: { kind: "character", characterId, equipped: false },
          to: { kind: "character", characterId, equipped: true } };
        const retry = planMoves(applySteps(plan.after, [step]), [item], { kind: "character", characterId },
          { ...ctx, pinned: protectedIds, spare: characterId });
        if (retry.moves.length) {
          plan.moves.push({ item, steps: [step, ...retry.moves[0].steps] });
          plan.after = retry.after;
          continue;
        }
      }
    }
    left.push({
      name: item.name,
      reason: crowdedOut
        ? `No room (your ${characterName(target)} holds ${CHARACTER_SLOTS} unequipped items per slot)`
        : problem,
    });
  }
  return { moves: plan.moves, left };
}

/** Names past this many are counted, so a big set's notes stay readable. */
const MAX_NAMES = 4;

function nameList(names: readonly (string | undefined)[]): string {
  const known = names.flatMap((n) => n ?? []);
  const shown = known.length > MAX_NAMES ? known.slice(0, MAX_NAMES - 1) : known;
  const rest = names.length - shown.length;
  if (rest === 0) return listAnd(shown);
  return listAnd([...shown, shown.length > 0 ? `${rest} more` : `${rest} ${rest === 1 ? "item" : "items"}`]);
}

/** One line per reason, naming what it kept back: "Equipped on your Titan: Helm A and Helm B". */
export function leftNotes(left: readonly GearLeft[]): string[] {
  const byReason = new Map<string, (string | undefined)[]>();
  for (const { name, reason } of left) byReason.set(reason, [...(byReason.get(reason) ?? []), name]);
  return [...byReason].map(([reason, names]) => `${reason}: ${nameList(names)}`);
}

/** What else had to move: spares sent to the vault, and items taken out of a full one. */
export function roomNotes(steps: readonly MoveStep[]): string[] {
  const line = (kind: MoveStep["to"]["kind"], text: string) => {
    const names = steps.filter((s) => s.to.kind === kind).map((s) => s.item.name);
    return names.length > 0 ? [`${text}: ${nameList(names)}`] : [];
  };
  return [
    ...line("vault", "Sent to the vault to make room"),
    ...line("character", "Taken out of your full vault to make room"),
  ];
}
