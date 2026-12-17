import { profileKey } from "../armory/keys";
import type { ArmorPiece } from "../armory/normalize";
import type { LoadoutWeapon } from "../armory/weapons";
import { applyLocks, lockOps } from "../inventory/lock-queue";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { locate, moveProblem } from "../inventory/moves";
import { inheritedWeapons, planRotation } from "./set-rotation";
import type { MoveStep } from "../inventory/smart-moves";
import type { QueryClient } from "@tanstack/react-query";
import { annotationsStore } from "../inventory/annotations";
import { recentlyMoved, requestMoves, moveOps } from "../inventory/move-queue";
import { peekInventory, settleMoves } from "../inventory/use-inventory";
import { describeLeft, planGearMoves, roomMoves, type GearMovePlan } from "./gear-move-plan";
import { spotFor, type GearSpot, type KnownSpots } from "./known-moves";
import type { SetSlotPlan } from "./slot-match";

export interface RotationSlot {
  index: number;
  gearIds: string[];
  /** Weapons saved in the matched final slot but omitted by its Conflux loadout. */
  restoreWeapons?: { id: string; hash: number }[];
  moves: GearMovePlan["moves"];
}

export interface SetStaging extends GearMovePlan {
  membershipId?: string;
  reserved: string[];
  restoreWeapons?: RotationSlot["restoreWeapons"];
  room: (MoveStep & { beforeSlot?: number })[];
  rotation?: RotationSlot[];
}

/** Simulate the whole set first, including matches. Fall back to staging one outfit at a time. */
export function planSetStaging(
  plans: readonly SetSlotPlan[], characterId: string, queryClient: QueryClient, weapons: readonly LoadoutWeapon[] = [],
): SetStaging {
  const gear = new Map<string, { instanceId: string; name: string }>();
  const last = plans.findLast(p => p.kind !== "blocked");
  const inherited = last ? inheritedWeapons(last, weapons) : [];
  const restoreWeapons = inherited.map(w => ({ id: w.instanceId, hash: w.itemHash }));
  let away = false;
  for (const plan of plans) {
    if (plan.kind === "blocked") continue;
    const items = plan === last && inherited.length
      ? [...plan.gear.filter(item => !inherited.some(w => w.slot === item.slot)), ...inherited]
      : plan.gear;
    for (const item of items) {
      gear.set(item.instanceId, item);
      if (item.characterId !== characterId || item.postmaster) away = true;
    }
  }
  const reserved = [...gear.keys()];
  const queued = moveOps.get().some(op => gear.has(op.itemKey));
  if (!away && !queued) return { reserved, restoreWeapons, room: [], moves: [], left: [] };
  const account = peekInventory(queryClient);
  if (!account) return { reserved, room: [], moves: [],
    left: [{ reason: "Refresh your inventory before moving gear" }] };
  const inventory = applyLocks(account.inventory, lockOps.get().filter(op => op.locked));
  const context = { annotations: annotationsStore.get(), recent: recentlyMoved() };
  const plan = planGearMoves(inventory, [...gear.values()], characterId, context, { applying: true });
  if (plan.left.length) {
    return { ...planRotation(plans, inventory, characterId, weapons, context), membershipId: account.membershipId };
  }
  const room = roomMoves(plan.moves);
  return { ...plan, reserved, restoreWeapons, room, membershipId: account.membershipId };
}

/** Direct Equip and Save normally transfer on the server. A worn weapon first
 * needs a replacement on its owner, so stage the weapons inside the same gear job. */
export async function stageWeapons(
  weapons: readonly LoadoutWeapon[], armor: readonly ArmorPiece[], characterId: string, queryClient: QueryClient,
): Promise<{ error?: string; staged?: Set<string> }> {
  const before = peekInventory(queryClient);
  const refresh = "Refresh your inventory before moving weapons";
  if (!before) return { error: refresh };
  try {
    await queryClient.refetchQueries({ queryKey: profileKey(before.membershipId) }, { throwOnError: true });
  } catch {
    return { error: refresh };
  }
  settleMoves(queryClient);
  const account = peekInventory(queryClient);
  if (!account || account.membershipId !== before.membershipId) return { error: refresh };
  const inventory = applyLocks(account.inventory, lockOps.get().filter(op => op.locked));
  // Keep the server transfer path when the refreshed locations still agree and no swap is needed.
  if (weapons.every(w => {
    const place = locate(inventory, w.instanceId)?.place;
    return place?.kind === "vault" ? w.location === "vault" :
      place?.kind === "character" && !w.postmaster && w.characterId === place.characterId &&
      (place.characterId === characterId || (!place.equipped && w.location !== "equipped"));
  })) return {};
  // With a full vault, an easy withdrawal of requested armor can open the transit space.
  const withdrawals = inventory.vaultCount === inventory.vaultCapacity ? armor.filter(piece => {
    const at = locate(inventory, piece.instanceId);
    return at?.place.kind === "vault" && !moveProblem(inventory, at.item, at.place, { kind: "character", characterId });
  }) : [];
  const gear = [...withdrawals, ...weapons];
  // Unlike sets, single equips have no preview authorizing unrelated vault withdrawals.
  const pinned = new Set(Object.values(inventory.vault).flat().map(item => item.key));
  const plan = planGearMoves(inventory, gear, characterId,
    { pinned, annotations: annotationsStore.get(), recent: recentlyMoved() }, { applying: true });
  const result = await stageSet({ ...plan, membershipId: account.membershipId, room: roomMoves(plan.moves),
    reserved: gear.map(w => w.instanceId) }, queryClient, () => false);
  return { error: result.error, staged: new Set(gear.map(w => w.instanceId)) };
}

export async function stageSet(
  plan: SetStaging, queryClient: QueryClient, stop: () => boolean, slot?: RotationSlot, receipts?: KnownSpots,
) {
  const spots = new Map<string, GearSpot>();
  if (plan.left.length) return { spots, error: plan.left.map(describeLeft).join(". ") };
  for (const op of slot ? [] : moveOps.get()) {
    if (op.status !== "done" || !plan.reserved.includes(op.itemKey)) continue;
    spots.set(op.itemKey, spotFor(op.to));
  }
  // Check the whole chain before moving even a vault spare. A later step can use
  // a spare the same slot just displaced, so replay the sources in order.
  const moves = slot?.moves ?? plan.moves;
  const room = slot ? roomMoves(moves) : roomMoves(moves).filter(step =>
    step.to.kind === "character" && step.to.equipped && !plan.reserved.includes(step.item.key));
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
  const batches = slot || room.length
    ? moves.flatMap(move => move.steps.map(step => [step]))
    : moves.map(m => m.steps);
  for (const steps of batches) {
    if (stop()) return { spots, error: "Stopped while moving gear" };
    if (room.includes(steps[0])) {
      const account = peekInventory(queryClient);
      const { key, name } = steps[0].item;
      const to = steps[0].to;
      if (to.kind === "character" && to.equipped && !plan.reserved.includes(key)) {
        const owner = account?.inventory.characters.find(c => c.id === to.characterId);
        const requested = moves.find(m => m.steps.includes(steps[0]))!.item;
        if (owner?.equipped[requested.bucketHash]?.key !== requested.key) {
          return { spots, error: `Refresh your gear before replacing ${requested.name}` };
        }
      }
      if (!account || account.membershipId !== plan.membershipId || locate(account.inventory, key)?.item.locked !== false
        || lockOps.get().some(op => op.instanceId === key && op.locked)) {
        return { spots, error: `Check the set again before moving ${name}` };
      }
    }
    const result = await requestMoves(steps, { queryClient, membershipId: plan.membershipId }, { notify: false });
    for (const { item, to } of steps.slice(0, result.ok ? steps.length : result.done)) {
      if (item.instanceId) spots.set(item.instanceId, spotFor(to));
    }
    // A partial hop is journalled by move-queue. Later moves depend on it,
    // so stop the run and let the next check reconcile the queue with the profile.
    if (!result.ok) return { spots, error: `${result.title} — ${result.message}` };
  }
  return { spots };
}
