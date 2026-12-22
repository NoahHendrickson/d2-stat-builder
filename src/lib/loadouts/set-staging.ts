import { profileKey } from "../armory/keys";
import { isSessionExpired } from "../armory/use-profile";
import type { ArmorPiece } from "../armory/normalize";
import type { LoadoutWeapon } from "../armory/weapons";
import { applyLocks, lockOps } from "../inventory/lock-queue";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { applySteps, locate } from "../inventory/moves";
import { slotWeapons, planRotation } from "./set-rotation";
import type { MoveStep, SmartContext } from "../inventory/smart-moves";
import type { InventoryItem, ManagerInventory } from "../inventory/build";
import type { QueryClient } from "@tanstack/react-query";
import { annotationsStore } from "../inventory/annotations";
import { recentlyMoved, requestMoves, moveOps } from "../inventory/move-queue";
import { peekInventory, settleMoves } from "../inventory/use-inventory";
import { describeLeft, leftNotes, planGearMoves, roomMoves, roomNotes, type GearMovePlan } from "./gear-move-plan";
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
  let plan = planGearMoves(inventory, [...gear.values()], characterId, context, { applying: true });
  if (plan.left.length) {
    const rotation = planRotation(plans, inventory, characterId, weapons, context);
    if (!rotation.left.length) return { ...rotation, membershipId: account.membershipId };
    // Saving slots in turn keeps locked gear where it is. When that can't work either,
    // a locked item may leave a full slot (it stays locked).
    const unlocking = planGearMoves(inventory, [...gear.values()], characterId, context, { applying: true, moveLocked: true });
    if (unlocking.left.length) {
      if (restoreWeapons.length) return withoutOptional(rotation.left.map(describeLeft).join(". "), plan.moves);
      // What can't come either way: its slots are blocked and the rest planned again, where
      // rotating may work once it's gone.
      const both = rotation.left.filter(l => unlocking.left.some(u => u.instanceId && u.instanceId === l.instanceId));
      return { ...rotation, left: both.length ? both : unlocking.left, membershipId: account.membershipId };
    }
    plan = unlocking;
  }
  const room = roomMoves(plan.moves);
  return { ...plan, reserved, restoreWeapons, room, membershipId: account.membershipId };
}

/**
 * Whether Equip or Save has to move some of `gear` itself before the server can do the
 * rest, judged from the page's inventory (see `clientMoves`). Gear on another character
 * counts too: the page may not know it's worn there now.
 */
export function needsClientMoves(
  gear: readonly (ArmorPiece | LoadoutWeapon)[], characterId: string, queryClient: QueryClient,
): boolean {
  if (gear.some(g => g.characterId && g.characterId !== characterId)) return true;
  const account = gearInventory(queryClient);
  if (!account) return false;
  return clientMoves(planForApply(account.inventory, gear, characterId, account.context), account.inventory, characterId).length > 0;
}

/** Everything `gear` needs to reach `characterId`, as Apply plans it. */
function planForApply(
  inventory: ManagerInventory, gear: readonly (ArmorPiece | LoadoutWeapon)[], characterId: string,
  context: Pick<SmartContext, "annotations" | "recent">,
) {
  const ids = gear.map(g => g.instanceId);
  return planGearMoves(inventory, gear, characterId, { ...context, pinned: new Set(ids) },
    { applying: true, needs: ids, moveLocked: true });
}

/**
 * The server stages gear itself, vaulting spares when a slot is full. It can't free gear
 * another character wears, or take something out of a full vault for room, and when the
 * plan puts more in the vault than it has room for, its own order can matter. The plan's
 * moves up to the last one that frees, relieves, or (then) puts anything in the vault are
 * the client's; the server does the rest.
 */
function clientMoves(plan: GearMovePlan, inventory: ManagerInventory, characterId: string): GearMovePlan["moves"] {
  const steps = plan.moves.flatMap(m => m.steps);
  // A move between characters is one step, but it passes through the vault.
  const crosses = steps.some(({ place, to }) => to.kind === "character" && "characterId" in place && place.characterId !== to.characterId);
  const deposits = steps.filter(step => step.to.kind === "vault").length + (crosses ? 1 : 0);
  const tight = deposits > (inventory.vaultCapacity ?? Infinity) - inventory.vaultCount;
  /** A step only the client can take: freeing worn gear, vault relief, or (when tight) a deposit. */
  const clientOnly = (step: MoveStep, moved: string) => !!step.replaces ||
    (tight && step.to.kind === "vault") ||
    (step.item.key !== moved && !step.standIn && step.place.kind === "vault" &&
      step.to.kind === "character" && step.to.characterId !== characterId);
  const last = plan.moves.findLastIndex(({ item, steps }) => steps.some(step => clientOnly(step, item.key)));
  return plan.moves.slice(0, last + 1);
}

/**
 * Direct Equip and Save transfer on the server, but some moves must come first (see
 * `clientMoves`). Plan from a fresh read and run those inside the same gear job. `notes`
 * say what stayed worn elsewhere, what other characters now wear and what else moved. A
 * slot save `needAll`s: nothing moves unless all of it can, and a failure is an `error`.
 * Equip goes on past a move that fails, with `spots`, where things are now, and the server
 * reports what didn't come.
 */
export async function stageGearForApply(
  gear: readonly (ArmorPiece | LoadoutWeapon)[], characterId: string, queryClient: QueryClient,
  { needAll, stop }: { needAll: boolean; stop: () => boolean },
): Promise<{ error?: string; spots: KnownSpots; notes: string[] }> {
  const membershipId = peekInventory(queryClient)?.membershipId;
  const unread = (signedOut = false) => ({ spots: new Map(), notes: [],
    ...(needAll || signedOut ? { error: "Refresh your inventory before moving gear" } : {}) });
  if (!membershipId) return unread();
  try { await queryClient.refetchQueries({ queryKey: profileKey(membershipId) }, { throwOnError: true }); }
  catch (err) { return unread(isSessionExpired(err) || peekInventory(queryClient)?.membershipId !== membershipId); }
  settleMoves(queryClient);
  const account = gearInventory(queryClient);
  if (account?.membershipId !== membershipId) return unread(true);
  const { inventory, context } = account;
  const spotsIn = (current: ManagerInventory) => new Map(gear.flatMap(({ instanceId }) => {
    const place = locate(current, instanceId)?.place;
    return place?.kind === "character" || place?.kind === "vault" ? [[instanceId, spotFor(place)] as const] : [];
  }));
  const spots = spotsIn(inventory);
  const plan = planForApply(inventory, gear, characterId, context);
  const moves = clientMoves(plan, inventory, characterId);
  // The server explains the rest of what stays behind itself.
  const wornLeft = plan.left.filter(({ instanceId }) => {
    const spot = instanceId ? spots.get(instanceId) : undefined;
    return spot?.location === "equipped" && spot.characterId !== characterId;
  });
  // A direct save lands only if every equip does (isFullyApplied), so one the plan already
  // knows can't come refuses it now, before anything moves.
  if (needAll && plan.left.length) return { error: plan.left.map(describeLeft).join(". "), spots, notes: [] };
  if (!moves.length && !wornLeft.length) return { spots, notes: [] };
  const ids = gear.map(g => g.instanceId);
  const result = await stageSet({ moves, membershipId, reserved: ids }, queryClient, stop, { keepGoing: !needAll });
  const wanted = new Set(moves.map(m => m.item.key));
  const roomMade = roomNotes(result.done.filter(s => !wanted.has(s.item.key)), inventory);
  const stuck = moves.flatMap(({ item }) => {
    const why = result.stuck.get(item.key);
    return why ? [describeLeft({ name: item.name, reason: why })] : [];
  });
  if (result.error && (needAll || result.reauth || stop())) return { error: result.error, spots, notes: roomMade };
  // A move that failed may have left its item partway, such as in the vault.
  const current = peekInventory(queryClient)?.inventory ?? inventory;
  return { spots: new Map([...spots, ...spotsIn(current), ...result.spots]),
    notes: [...(result.error ? [result.error] : []), ...stuck, ...leftNotes(wornLeft, inventory), ...roomMade] };
}

interface StageResult {
  /** Where each moved item is now. */
  spots: Map<string, GearSpot>;
  done: MoveStep[];
  error?: string;
  reauth?: boolean;
}

/**
 * Run the staging moves, one requested item at a time. A failed move stops the run, unless
 * `keepGoing`: then it lands in `stuck`, with why, and the next one goes ahead. Only a
 * move Bungie would refuse again (`blocked`), one whose answer was lost (`unknown`, so the
 * inventory is no longer known) or a lost sign-in stops it then.
 */
export async function stageSet(
  plan: Pick<SetStaging, "moves" | "reserved" | "membershipId">,
  queryClient: QueryClient, stop: () => boolean, { keepGoing = false }: { keepGoing?: boolean } = {},
): Promise<StageResult & { stuck: Map<string, string> }> {
  const out: StageResult = { spots: new Map(), done: [] };
  const stuck = new Map<string, string>();
  for (const op of moveOps.get()) {
    if (op.status !== "done" || !plan.reserved.includes(op.itemKey)) continue;
    out.spots.set(op.itemKey, spotFor(op.to));
  }
  for (const { item, steps } of plan.moves) {
    if (stop()) return { ...out, stuck, error: "Stopped while moving gear" };
    const failure = await sendSteps(steps, queryClient, plan.membershipId, [], out);
    if (!failure) continue;
    // The plan's later moves were planned as if this one went: Bungie refuses any that
    // can't go now, and those are stuck too.
    if (keepGoing && failure.skippable) {
      stuck.set(item.key, failure.reason);
      continue;
    }
    // Otherwise stop the run and let the next check reconcile the queue with the profile.
    return { ...out, stuck, reauth: failure.reauth, error: failure.error };
  }
  return { ...out, stuck };
}

/**
 * Run one rotation slot's moves a step at a time, once the whole chain checks out. The
 * first failure stops it: later slots depend on every one.
 */
export async function stageRotationSlot(
  plan: Pick<SetStaging, "membershipId">, slot: RotationSlot,
  queryClient: QueryClient, stop: () => boolean, receipts?: KnownSpots,
): Promise<StageResult> {
  const out: StageResult = { spots: new Map(), done: [] };
  // Check the whole chain before moving even a vault spare. A later step can use
  // a spare the same slot just displaced, so replay the sources in order.
  const room = roomMoves(slot.moves);
  if (room.length) {
    const account = peekInventory(queryClient);
    const sources = new Map(receipts);
    for (const { item, place, to } of room) {
      const live = account && locate(account.inventory, item.key);
      const source = sources.get(item.key) ?? (live && (live.place.kind === "character" || live.place.kind === "vault")
        ? spotFor(live.place) : undefined);
      const expected = place.kind === "character" || place.kind === "vault" ? spotFor(place) : undefined;
      if (!live || account?.membershipId !== plan.membershipId || lockedSince(item, live.item) ||
          (!equips(to) && live.item.transferStatus & NOT_TRANSFERRABLE) ||
          !source || !expected || source.location !== expected.location || source.characterId !== expected.characterId) {
        return { ...out, error: `Check the set again before moving ${item.name}` };
      }
      sources.set(item.key, spotFor(to));
    }
  }
  for (const step of slot.moves.flatMap(move => move.steps)) {
    if (stop()) return { ...out, error: "Stopped while moving gear" };
    const failure = await sendSteps([step], queryClient, plan.membershipId, room, out);
    if (failure) return { ...out, reauth: failure.reauth, error: failure.error };
  }
  return out;
}

/**
 * Check each displacement in `steps` immediately before sending them (vault relief
 * included), then send them, adding what ran to `out`. A partial hop is journalled by
 * move-queue. On failure: `reason` for a list of stuck items, `error` to stop on, and
 * whether the next move may still go.
 */
async function sendSteps(
  steps: readonly MoveStep[], queryClient: QueryClient, membershipId: string | undefined,
  room: readonly MoveStep[], out: StageResult,
): Promise<{ reason: string; error: string; reauth?: boolean; skippable: boolean } | undefined> {
  const error = checkDisplacements(steps, queryClient, membershipId, room);
  if (error) return { reason: error, error, skippable: true };
  const result = await requestMoves(steps, { queryClient, membershipId }, { notify: false });
  const ran = steps.slice(0, result.ok ? steps.length : result.done);
  out.done.push(...ran);
  for (const { item, to } of ran) if (item.instanceId) out.spots.set(item.instanceId, spotFor(to));
  if (result.ok) return undefined;
  return { reason: result.message, error: `${result.title} — ${result.message}`, reauth: result.reauth,
    skippable: !result.reauth && !result.blocked && !result.unknown };
}

/** Equipping an item where it is: the one step that doesn't need it to be transferable. */
const equips = (to: MoveStep["to"]) => to.kind === "character" && !!to.equipped;

/** The player locked it after the plan was made. One planned while locked may go: its lock stays on. */
function lockedSince(planned: InventoryItem, live: InventoryItem) {
  return !planned.locked && (live.locked || lockOps.get().some(op => op.instanceId === live.key && op.locked));
}

/** Recheck the source and outstanding locks just before `steps` run, for each swap and each
 * displacement in `room`. The steps before one count as done: they can fetch its spare. */
export function checkDisplacements(
  steps: readonly MoveStep[], queryClient: QueryClient, membershipId?: string, room: readonly MoveStep[] = [],
) {
  const account = peekInventory(queryClient);
  let inventory = account?.inventory;
  for (const step of steps) {
    const { key, name } = step.item;
    const { to, replaces: requested } = step;
    const before = inventory;
    inventory = before && applySteps(before, [step]);
    if (!requested && !room.includes(step)) continue;
    if (requested && to.kind === "character") {
      const owner = before?.characters.find(c => c.id === to.characterId);
      const worn = owner?.equipped[requested.bucketHash];
      if (!owner || worn?.key !== requested.key || worn.transferStatus & NOT_TRANSFERRABLE ||
          !owner.inventory[requested.bucketHash]?.some(i => i.key === key)) {
        return `The gear needed to replace ${requested.name} has changed`;
      }
    }
    const live = before && locate(before, key)?.item;
    if (!live || account?.membershipId !== membershipId || lockedSince(step.item, live)) {
      return `${name} is locked or has moved`;
    }
  }
}

/** The account's gear with the locks still on their way to Bungie. */
export function gearInventory(queryClient: QueryClient) {
  const account = peekInventory(queryClient);
  if (!account) return;
  const inventory = applyLocks(account.inventory, lockOps.get().filter(op => op.locked));
  return { inventory, membershipId: account.membershipId,
    context: { annotations: annotationsStore.get(), recent: recentlyMoved() } };
}
