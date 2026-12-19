// "Move gear": bring a loadout's or an activity set's weapons and armor onto a character,
// leaving the destination outfit alone. Plans what fits with the Items page's smart moves.
// Pure — the run is in gear-move.ts.
import { TIER_EXOTIC, WEAPON_BUCKETS } from "../armory/stats";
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
}

export interface GearMovePlan {
  moves: PlannedMove[];
  left: GearLeft[];
}

/** Only weapons carried by the original owner qualify, even after vault relief. */
export function weaponReplacements(inventory: ManagerInventory) {
  return new Map(inventory.characters.flatMap(c => WEAPON_ROWS.flatMap(({ hash }) =>
    (c.inventory[hash] ?? []).filter(i => !i.locked && i.tierType !== TIER_EXOTIC).map(i => [i.key, c.id] as const))));
}

/** Exclude every hop of the requested item, including transit through the vault. */
export function roomMoves(moves: readonly PlannedMove[]): MoveStep[] {
  return moves.flatMap(move => move.steps.filter(step => step.item.key !== move.item.key));
}

/**
 * The moves that put as much of `gear` as fits in `characterId`'s inventory. Items already
 * there are skipped. A full slot sends its least wanted item to the vault, but never one of
 * `gear`. Only Apply can equip a set item to make room on the target character.
 */
export function planGearMoves(
  inventory: ManagerInventory,
  gear: readonly WantedGear[],
  characterId: string,
  ctx: Pick<SmartContext, "annotations" | "recent" | "pinned" | "finished" | "replacements">,
  { applying = false }: { applying?: boolean } = {},
): GearMovePlan {
  const target = inventory.characters.find((c) => c.id === characterId);
  if (!target) return { moves: [], left: gear.map((g) => ({ name: g.name, reason: "Their character is gone" })) };
  const setIds = new Set(gear.flatMap((g) => g.instanceId ?? []));
  const protectedIds = new Set([...setIds, ...(ctx.pinned ?? [])]);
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
    if (!usableBy(item, target)) {
      left.push({ instanceId, name: item.name, reason: `Your ${characterName(target)} can't wear` });
    } else if (place.kind === "character" && place.equipped &&
        !(ctx.replacements && WEAPON_BUCKETS[item.bucketHash])) {
      const wearer = inventory.characters.find((c) => c.id === place.characterId)!;
      left.push({ name: item.name, reason: `Equipped on your ${characterName(wearer)}` });
    } else {
      if (place.kind !== "postmaster" && item.transferStatus & NOT_TRANSFERRABLE) {
        left.push({ instanceId, name: item.name, reason: "Cannot transfer" });
      } else queue.push(item);
    }
  }

  // A full vault is eased onto the other characters, so the room here goes to the gear.
  const context = { ...ctx, pinned: protectedIds, spare: characterId };
  // Apply lists required gear first. Prioritize withdrawals only if we need the space.
  const ordered = ctx.replacements && planMoves(inventory, queue, { kind: "character", characterId }, context);
  const plan = ordered && !ordered.left.length && !roomMoves(ordered.moves).some(s => s.place.kind === "vault")
    ? ordered : planMoves(inventory, queue, { kind: "character", characterId }, context, { easyFirst: true });
  let owner = plan.after.characters.find(c => c.id === characterId)!;
  for (const { item, problem } of plan.left) {
    const slot = owner.inventory[item.bucketHash] ?? [];
    const crowdedOut = slot.length >= CHARACTER_SLOTS && slot.every(i => protectedIds.has(i.key));
    if (applying && crowdedOut) {
      const retry = freePocket(plan.after, owner, slot, setIds, item, context);
      if (retry) {
        plan.moves.push(retry.move);
        plan.after = retry.after;
        owner = plan.after.characters.find(c => c.id === characterId)!;
        continue;
      }
    }
    let reason = problem;
    if (crowdedOut && ctx.finished) {
      reason = "No room. No unlocked spare or finished piece can move to the vault.";
    } else if (crowdedOut) {
      reason = applying && slot.some(i => !setIds.has(i.key))
        ? "No room. Locked gear is taking up space in this slot."
        : `No room (your ${characterName(target)} holds ${CHARACTER_SLOTS} unequipped items per slot)`;
    }
    left.push({ instanceId: item.key, name: item.name, reason });
  }
  return { moves: plan.moves, left };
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
  const retry = planMoves(applySteps(inventory, [step]), [item], target, ctx);
  if (retry.moves.length) return { move: { item, steps: [step, ...retry.moves[0].steps] }, after: retry.after };
}

/** Names past this many are counted, so a big set's notes stay readable. */
const MAX_NAMES = 4;

function nameList(names: readonly (string | undefined)[], limit = MAX_NAMES): string {
  const known = names.flatMap((n) => n ?? []);
  const shown = known.length > limit ? known.slice(0, limit - 1) : known;
  const rest = names.length - shown.length;
  if (rest === 0) return listAnd(shown);
  return listAnd([...shown, shown.length > 0 ? `${rest} more` : `${rest} ${rest === 1 ? "item" : "items"}`]);
}

export function describeLeft({ name, reason }: GearLeft): string {
  return name ? `${name} — ${reason}` : reason;
}

/** One line per reason, naming what it kept back: "Equipped on your Titan: Helm A and Helm B". */
export function leftNotes(left: readonly GearLeft[], inventory: ManagerInventory): string[] {
  const byReason = new Map<string, (string | undefined)[]>();
  for (const { instanceId, name, reason } of left) {
    const place = instanceId ? locate(inventory, instanceId)?.place : undefined;
    let where = "";
    if (place?.kind === "vault") where = "In the vault";
    if (place?.kind === "character" || place?.kind === "postmaster") {
      const owner = characterName(inventory.characters.find(c => c.id === place.characterId)!);
      where = place.kind === "postmaster" ? `At your ${owner}’s Postmaster`
        : `${place.equipped ? "Equipped on" : "On"} your ${owner}`;
    }
    const why = where ? `${where} — ${reason}` : reason;
    byReason.set(why, [...(byReason.get(why) ?? []), name]);
  }
  return [...byReason].map(([reason, names]) => `${reason}: ${nameList(names, Infinity)}`);
}

/** What else had to move: spares sent to the vault, and items taken out of a full one. */
export function roomNotes(steps: readonly MoveStep[], inventory: ManagerInventory): string[] {
  const line = (kind: MoveStep["to"]["kind"], text: string) => {
    const names = steps.filter((s) => !s.replaces && s.to.kind === kind).map((s) => s.item.name);
    return names.length > 0 ? [`${text}: ${nameList(names)}`] : [];
  };
  return [
    ...steps.flatMap(({ item, replaces, to }) => {
      if (!replaces || to.kind !== "character") return [];
      const owner = characterName(inventory.characters.find(c => c.id === to.characterId)!);
      return [`Your ${owner} equipped ${item.name} in place of ${replaces.name}`];
    }),
    ...line("vault", "Sent to the vault to make room"),
    ...line("character", "Taken out of your full vault to make room"),
  ];
}
