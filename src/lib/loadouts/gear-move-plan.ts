// "Move gear": bring a loadout's or an activity set's weapons and armor onto a character,
// leaving the destination outfit alone. Plans what fits with the Items page's smart moves.
// Pure — the run is in gear-move.ts.
import { TIER_EXOTIC } from "../armory/stats";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { listAnd } from "../format-list";
import { planMoves, type PlannedMove } from "../inventory/batch-moves";
import { ARMOR_ROWS, WEAPON_ROWS } from "../inventory/buckets";
import type { InventoryItem, ManagerInventory, ManagerCharacter } from "../inventory/build";
import { CHARACTER_SLOTS, applySteps, characterName, locate } from "../inventory/moves";
import { usableBy, type MoveStep, type SmartContext } from "../inventory/smart-moves";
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
export interface GearLeft extends WantedGear {
  reason: string;
  /** The set slot (0-based) a rotation was planning when it got stuck. */
  slotIndex?: number;
}

export interface GearMovePlan {
  moves: PlannedMove[];
  left: GearLeft[];
}

/** Exclude every hop of the requested item, including transit through the vault. */
export function roomMoves(moves: readonly PlannedMove[]): MoveStep[] {
  return moves.flatMap(move => move.steps.filter(step => step.item.key !== move.item.key));
}

/**
 * The moves that put as much of `gear` as fits in `characterId`'s inventory. Items already
 * there are skipped. A full slot sends its least wanted item to the vault, but never one of
 * `gear`. One another character wears is freed by equipping something else there, never
 * one of `gear` or `needs` (what the whole loadout or set uses, when that's more). Only
 * Apply can equip a set item to make room on the target character. Apply leaves carried
 * locked items alone, unless `moveLocked`: then they leave a full slot when nothing else can.
 */
export function planGearMoves(
  inventory: ManagerInventory,
  gear: readonly WantedGear[],
  characterId: string,
  ctx: Pick<SmartContext, "annotations" | "recent" | "pinned" | "finished">,
  { applying = false, needs = [], moveLocked = false }: { applying?: boolean; needs?: Iterable<string>; moveLocked?: boolean } = {},
): GearMovePlan {
  const target = inventory.characters.find((c) => c.id === characterId);
  if (!target) return { moves: [], left: gear.map(({ instanceId, name }) => ({ instanceId, name, reason: "Their character is gone" })) };
  const setIds = new Set(gear.flatMap((g) => g.instanceId ?? []));
  const pinned = new Set([...setIds, ...(ctx.pinned ?? [])]);
  /** Carried locked items, which Apply leaves alone. */
  const lockedIds = new Set<string>();
  if (applying) {
    for (const c of inventory.characters) {
      for (const items of Object.values(c.inventory)) {
        for (const i of items) if (i.locked && !pinned.has(i.key)) lockedIds.add(i.key);
      }
    }
  }
  const protectedIds = new Set([...pinned, ...lockedIds]);
  const left: GearLeft[] = [];
  const queue: InventoryItem[] = [];
  for (const { instanceId, name } of gear) {
    const found = instanceId ? locate(inventory, instanceId) : undefined;
    if (!found) {
      left.push({ instanceId, name, reason: "No longer in your inventory" });
      continue;
    }
    const { item, place } = found;
    if (!GEAR_BUCKETS.has(item.bucketHash)) continue;
    if (place.kind === "character" && place.characterId === characterId) continue;
    if (!usableBy(item, target)) {
      left.push({ instanceId, name: item.name, reason: `Your ${characterName(target)} can't wear` });
    } else {
      if (place.kind !== "postmaster" && item.transferStatus & NOT_TRANSFERRABLE) {
        left.push({ instanceId, name: item.name, reason: "Cannot transfer" });
      } else queue.push(item);
    }
  }

  // A full vault is eased onto the other characters, so the room here goes to the gear.
  const context = { ...ctx, gathering: { needs: new Set([...setIds, ...needs]) }, pinned: protectedIds, spare: characterId };
  // Apply lists required gear first. Prioritize withdrawals only if we need the space.
  const ordered = planMoves(inventory, queue, { kind: "character", characterId }, context);
  const plan = !ordered.left.length && !roomMoves(ordered.moves).some(s => s.place.kind === "vault" && !s.standIn)
    ? ordered : planMoves(inventory, queue, { kind: "character", characterId }, context, { easyFirst: true });
  // Freeing a worn exotic can let an exotic stand in for what's worn beside it: those go first,
  // and the rest try again.
  const exoticsFirst = [...plan.left].sort((a, b) => Number(b.item.tierType === TIER_EXOTIC) - Number(a.item.tierType === TIER_EXOTIC));
  const crowdedReason = (slot: InventoryItem[]) => {
    if (ctx.finished) return "No room. No unlocked spare or finished piece can move to the vault.";
    return applying && slot.some(i => !setIds.has(i.key))
      ? "No room. Locked gear is taking up space in this slot."
      : `No room (your ${characterName(target)} holds ${CHARACTER_SLOTS} unequipped items per slot)`;
  };
  for (const { item, problem } of exoticsFirst) {
    const owner = plan.after.characters.find(c => c.id === characterId)!;
    const slot = owner.inventory[item.bucketHash] ?? [];
    const crowdedOut = slot.length >= CHARACTER_SLOTS && slot.every(i => protectedIds.has(i.key));
    const retry = planOne(plan.after, item, characterId, context) ??
      (applying && crowdedOut ? freePocket(plan.after, owner, slot, setIds, item, context) : undefined) ??
      (moveLocked && lockedIds.size ? planOne(plan.after, item, characterId, { ...context, pinned }) : undefined);
    if (retry) {
      plan.moves.push(retry.move);
      plan.after = retry.after;
    } else {
      left.push({ instanceId: item.key, name: item.name, reason: crowdedOut ? crowdedReason(slot) : problem });
    }
  }
  return { moves: plan.moves, left };
}

/** `item`'s move onto `characterId` and the inventory after it, when it can go. */
function planOne(inventory: ManagerInventory, item: InventoryItem, characterId: string, ctx: SmartContext) {
  const { moves: [move], after } = planMoves(inventory, [item], { kind: "character", characterId }, ctx);
  return move && { move, after };
}

/** Try a previewed non-exotic in place of an unrelated, unlocked item, then simulate the pull. */
function freePocket(
  inventory: ManagerInventory, owner: ManagerCharacter, slot: InventoryItem[],
  setIds: ReadonlySet<string>, item: InventoryItem, ctx: SmartContext,
) {
  const worn = owner.equipped[item.bucketHash];
  if (!worn || worn.locked || ctx.pinned?.has(worn.key)) return;
  const swap = slot.find(i => setIds.has(i.key) && i.tierType !== TIER_EXOTIC && usableBy(i, owner));
  if (!swap) return;
  const target = { kind: "character" as const, characterId: owner.id };
  const step: MoveStep = { item: swap, place: { ...target, equipped: false }, to: { ...target, equipped: true } };
  const pull = planOne(applySteps(inventory, [step]), item, owner.id, ctx);
  return pull && { move: { item, steps: [step, ...pull.move.steps] }, after: pull.after };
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

export function describeLeft({ name, reason, slotIndex }: GearLeft): string {
  const why = slotIndex === undefined ? reason : `Slot ${slotIndex + 1} — ${reason}`;
  return name ? `${name} — ${why}` : why;
}

/** Name the requested items first, even if Bungie refused a different item. */
export function leftNotes(left: readonly GearLeft[], inventory: ManagerInventory): string[] {
  return left.map(({ instanceId, name, reason, slotIndex }) => {
    const place = instanceId ? locate(inventory, instanceId)?.place : undefined;
    let where = "";
    if (place?.kind === "vault") where = "In the vault";
    if (place?.kind === "character" || place?.kind === "postmaster") {
      const owner = characterName(inventory.characters.find(c => c.id === place.characterId)!);
      where = place.kind === "postmaster" ? `At your ${owner}’s Postmaster`
        : `${place.equipped ? "Equipped on" : "On"} your ${owner}`;
    }
    return describeLeft({ name: name ?? "1 item", reason: where ? `${where} — ${reason}` : reason, slotIndex });
  });
}

/** What else had to move: spares sent to the vault, and items taken out of a full one. */
export function roomNotes(steps: readonly MoveStep[], inventory: ManagerInventory): string[] {
  // One fetched to be equipped is named once, with what it replaced.
  const equipped = new Set(steps.flatMap((s) => (s.replaces ? [s.item.key] : [])));
  const line = (kind: MoveStep["to"]["kind"], text: string) => {
    const names = steps.filter((s) => !equipped.has(s.item.key) && s.to.kind === kind).map((s) => s.item.name);
    return names.length > 0 ? [`${text}: ${nameList(names)}`] : [];
  };
  return [
    ...steps.flatMap(({ item, replaces, to }) => {
      if (!replaces || to.kind !== "character") return [];
      const owner = characterName(inventory.characters.find(c => c.id === to.characterId)!);
      return [`Your ${owner} equipped ${item.name} in place of ${replaces.name}`];
    }),
    ...line("vault", "Sent to the vault to make room"),
    ...line("character", "Moved to another character to make room"),
  ];
}
