import { profileKey } from "../armory/keys";
import type { ArmorPiece } from "../armory/normalize";
import type { LoadoutWeapon } from "../armory/weapons";
import { applyLocks, lockOps } from "../inventory/lock-queue";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { locate, moveProblem } from "../inventory/moves";
import { slotWeapons, planRotation } from "./set-rotation";
import type { MoveStep } from "../inventory/smart-moves";
import type { QueryClient } from "@tanstack/react-query";
import { annotationsStore } from "../inventory/annotations";
import { recentlyMoved, requestMoves, moveOps } from "../inventory/move-queue";
import { peekInventory, settleMoves } from "../inventory/use-inventory";
import { describeLeft, planGearMoves, roomMoves, weaponReplacements, type GearMovePlan } from "./gear-move-plan";
import { spotFor, type GearSpot, type KnownSpots } from "./known-moves";
import type { SetSlotPlan } from "./slot-match";

export interface RotationSlot {
  index: number;
  gearIds: string[];
  moves: GearMovePlan["moves"];
}

export interface SetStaging extends GearMovePlan {
  membershipId?: string;
  reserved: string[];
  warning?: string;
  /** Weapons saved in the matched final slot but omitted by its Conflux loadout. */
  restoreWeapons?: { id: string; hash: number }[];
  room: (MoveStep & { beforeSlot?: number })[];
  rotation?: RotationSlot[];
}

/** Simulate the whole set first, including matches. Fall back to staging one outfit at a time. */
export function planSetStaging(
  plans: readonly SetSlotPlan[], characterId: string, queryClient: QueryClient, weapons: readonly LoadoutWeapon[] = [],
): SetStaging {
  const gear = new Map<string, { instanceId: string; name: string }>();
  const last = plans.findLast(p => p.kind !== "blocked");
  const final = weapons.length && last && last.kind !== "apply"
    ? slotWeapons(last, weapons, { id: characterId, classType: last.saved.loadout.classType }) : undefined;
  const restoreWeapons = final?.inherited ?? [];
  // Retry only the simulation, preserving the real slot and every explicit Conflux choice.
  const withoutOptional = (reason: string, moves: GearMovePlan["moves"] = []) => {
    const failed = restoreWeapons.filter(({ id }) => !moves.some(m => m.item.key === id) &&
      weapons.find(w => w.instanceId === id)?.characterId !== characterId);
    const drop = failed.length ? failed : restoreWeapons;
    const reduced = plans.map(p => p !== last ? p : { ...p, slot: { ...p.slot,
      items: p.slot.items.filter(i => !drop.some(w => w.id === i.itemInstanceId)) } });
    const fallback = planSetStaging(reduced, characterId, queryClient, weapons);
    return fallback.left.length ? fallback : { ...fallback, warning: `Couldn't move optional weapons for the final slot. ${reason}` };
  };
  if (restoreWeapons.length && final?.swap.blocked) return withoutOptional(final.swap.blocked);
  let away = false;
  for (const plan of plans) {
    if (plan.kind === "blocked") continue;
    const items = plan === last && final && restoreWeapons.length ? [...plan.compiled.equipArmor, ...final.swap.equip] : plan.gear;
    for (const item of items) {
      gear.set(item.instanceId, item);
      if (item.characterId !== characterId || item.postmaster) away = true;
    }
  }
  const reserved = [...gear.keys()];
  const queued = moveOps.get().some(op => gear.has(op.itemKey));
  if (!away && !queued) return { reserved, restoreWeapons, room: [], moves: [], left: [] };
  const account = gearInventory(queryClient);
  if (!account && restoreWeapons.length) return withoutOptional("Inventory unavailable.");
  if (!account) return { reserved, room: [], moves: [],
    left: [{ reason: "Refresh your inventory before moving gear" }] };
  const { inventory, context } = account;
  const plan = planGearMoves(inventory, [...gear.values()], characterId, context, { applying: true });
  if (plan.left.length) {
    const rotation = planRotation(plans, inventory, characterId, weapons, context);
    if (rotation.left.length && restoreWeapons.length) return withoutOptional(rotation.left.map(describeLeft).join(". "), plan.moves);
    return { ...rotation, membershipId: account.membershipId };
  }
  const room = roomMoves(plan.moves);
  return { ...plan, reserved, restoreWeapons, room, membershipId: account.membershipId };
}

/** Direct Equip and Save normally transfer on the server. A worn weapon first
 * needs a replacement on its owner, so stage the weapons inside the same gear job. */
export async function stageWeapons(
  weapons: readonly LoadoutWeapon[], armor: readonly ArmorPiece[], characterId: string, queryClient: QueryClient,
  stop: () => boolean,
): Promise<{ error?: string; spots?: KnownSpots }> {
  const membershipId = peekInventory(queryClient)?.membershipId;
  const refresh = "Refresh your inventory before moving weapons";
  if (!membershipId) return { error: refresh };
  try { await queryClient.refetchQueries({ queryKey: profileKey(membershipId) }, { throwOnError: true }); }
  catch { return { error: refresh }; }
  settleMoves(queryClient);
  const account = gearInventory(queryClient);
  if (!account || account.membershipId !== membershipId) return { error: refresh };
  const { inventory, context } = account;
  const spots = new Map<string, GearSpot>();
  for (const w of weapons) {
    const place = locate(inventory, w.instanceId)?.place;
    if (place?.kind === "character" || place?.kind === "vault") spots.set(w.instanceId, spotFor(place));
  }
  if (![...spots.values()].some(s => s.location === "equipped" && s.characterId !== characterId)) return { spots };
  // With a full vault, an easy withdrawal of requested armor can open the transit space.
  const withdrawals = inventory.vaultCount === inventory.vaultCapacity ? armor.filter(piece => {
    const at = locate(inventory, piece.instanceId);
    return at?.place.kind === "vault" && !moveProblem(inventory, at.item, at.place, { kind: "character", characterId });
  }) : [];
  const gear = [...withdrawals, ...weapons];
  const pinned = new Set(Object.values(inventory.vault).flat().map(item => item.key));
  const plan = planGearMoves(inventory, gear, characterId,
    { ...context, pinned }, { applying: true });
  const result = await stageSet({ ...plan, membershipId, reserved: gear.map(w => w.instanceId) }, queryClient, stop);
  return { error: result.error, spots: new Map([...spots, ...result.spots]) };
}

export async function stageSet(
  plan: Pick<SetStaging, "moves" | "left" | "reserved" | "membershipId">,
  queryClient: QueryClient, stop: () => boolean, slot?: RotationSlot, receipts?: KnownSpots,
) {
  const spots = new Map<string, GearSpot>();
  if (plan.left.length) return { spots, error: plan.left.map(describeLeft).join(". ") };
  for (const op of slot ? [] : moveOps.get()) {
    if (op.status !== "done" || !plan.reserved.includes(op.itemKey)) continue;
    spots.set(op.itemKey, spotFor(op.to));
  }
  // Check the whole chain before moving even a vault spare. A later step can use
  // a spare the same slot just displaced, so replay the sources in order.
  const room = slot ? roomMoves(slot.moves) : [];
  if (room.length) {
    const account = peekInventory(queryClient);
    const sources = new Map(receipts);
    for (const { item, place, to } of room) {
      const live = account && locate(account.inventory, item.key);
      const source = sources.get(item.key) ?? (live && (live.place.kind === "character" || live.place.kind === "vault")
        ? spotFor(live.place) : undefined);
      const expected = place.kind === "character" || place.kind === "vault" ? spotFor(place) : undefined;
      if (!live || account?.membershipId !== plan.membershipId || live.item.locked ||
          live.item.transferStatus & NOT_TRANSFERRABLE || lockOps.get().some(op => op.instanceId === item.key && op.locked) ||
          !source || !expected || source.location !== expected.location || source.characterId !== expected.characterId) {
        return { spots, error: `Check the set again before moving ${item.name}` };
      }
      sources.set(item.key, spotFor(to));
    }
  }
  // Check each displacement immediately before sending it, including after vault relief.
  const batches = slot ? slot.moves.flatMap(move => move.steps.map(step => [step])) : plan.moves.map(m => m.steps);
  for (const steps of batches) {
    if (stop()) return { spots, error: "Stopped while moving gear" };
    const error = checkDisplacements(steps.filter(s => s.replaces || room.includes(s)), queryClient, plan.membershipId);
    if (error) return { spots, error };
    const result = await requestMoves(steps, { queryClient, membershipId: plan.membershipId }, { notify: false });
    for (const { item, to } of steps.slice(0, result.ok ? steps.length : result.done)) {
      if (item.instanceId) spots.set(item.instanceId, spotFor(to));
    }
    // A partial hop is journalled by move-queue. Later moves depend on it,
    // so stop the run and let the next check reconcile the queue with the profile.
    if (!result.ok) return { spots, reauth: result.reauth, error: `${result.title} — ${result.message}` };
  }
  return { spots };
}

/** Recheck the source and outstanding locks just before a planned swap or displacement. */
export function checkDisplacements(steps: readonly MoveStep[], queryClient: QueryClient, membershipId?: string) {
  for (const step of steps) {
    const account = peekInventory(queryClient);
    const { key, name } = step.item;
    const { to, replaces: requested } = step;
    if (requested && to.kind === "character") {
      const owner = account?.inventory.characters.find(c => c.id === to.characterId);
      const worn = owner?.equipped[requested.bucketHash];
      if (!owner || worn?.key !== requested.key || worn.transferStatus & NOT_TRANSFERRABLE ||
          !owner.inventory[requested.bucketHash]?.some(i => i.key === key && !(i.transferStatus & NOT_TRANSFERRABLE))) {
        return `The gear needed to replace ${requested.name} has changed`;
      }
    }
    if (!account || account.membershipId !== membershipId || locate(account.inventory, key)?.item.locked !== false
      || lockOps.get().some(op => op.instanceId === key && op.locked)) {
      return `${name} is locked or has moved`;
    }
  }
}

/** Take current locks into account without borrowing spares brought over during the job. */
export function gearInventory(queryClient: QueryClient, original?: ReadonlyMap<string, string>) {
  const account = peekInventory(queryClient);
  if (!account) return;
  const inventory = applyLocks(account.inventory, lockOps.get().filter(op => op.locked));
  const replacements = weaponReplacements(inventory);
  if (original) for (const [id, owner] of replacements) if (original.get(id) !== owner) replacements.delete(id);
  return { inventory, membershipId: account.membershipId,
    context: { annotations: annotationsStore.get(), recent: recentlyMoved(), replacements } };
}
