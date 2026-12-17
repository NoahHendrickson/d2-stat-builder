import type { LoadoutWeapon } from "../armory/weapons";
import type { ManagerInventory } from "../inventory/build";
import { applyMoves, applySteps, mapItems } from "../inventory/moves";
import type { SmartContext } from "../inventory/smart-moves";
import { planWeaponSwap } from "./exotic-swap";
import { planGearMoves, roomMoves } from "./gear-move-plan";
import type { RotationSlot, SetStaging } from "./set-staging";
import type { SetSlotPlan } from "./slot-match";

/** A matched final slot keeps the guns in positions left unspecified by Conflux. */
export function inheritedWeapons(plan: Exclude<SetSlotPlan, { kind: "blocked" }>, owned: readonly LoadoutWeapon[]) {
  return plan.kind === "apply" ? [] : owned.filter(w =>
    plan.slot.items.some(item => item.itemInstanceId === w.instanceId) &&
    !plan.resolved.weapons.some(item => item.weapon?.slot === w.slot));
}

/** Replay in assignment order. Only actual saves and the final outfit need to land. */
export function planRotation(
  plans: readonly SetSlotPlan[], inventory: ManagerInventory, characterId: string,
  weapons: readonly LoadoutWeapon[], context: SmartContext,
): SetStaging {
  const runnable = plans.filter(p => p.kind !== "blocked");
  const character = inventory.characters.find(c => c.id === characterId);
  const lastUse = new Map<string, number>();
  const schedule = [];
  let owned = weapons;
  const blocked = (left: SetStaging["left"]): SetStaging => ({ left, moves: [], room: [], reserved: [] });
  if (!character) return blocked([{ reason: "Their character is gone" }]);

  // Identify every dependency before releasing anything. An earlier slot can introduce
  // an exotic that needs a different legendary replacement from the initial preview.
  for (const [position, plan] of runnable.entries()) {
    if (plan.kind !== "apply" && plan !== runnable.at(-1)) {
      for (const item of plan.gear) lastUse.set(item.instanceId, position);
      continue;
    }
    const desired = plan.resolved.weapons.flatMap(w => w.weapon ?? []);
    // A skipped final keeps its in-game weapons, including positions Conflux left
    // unspecified. Reserve them before picking an automatic exotic replacement.
    const inherited = inheritedWeapons(plan, owned);
    const swap = planWeaponSwap([...desired, ...inherited], owned, character);
    if (swap.blocked) return blocked([{ reason: `Slot ${plan.index + 1} — ${swap.blocked}` }]);
    const gear = [...plan.compiled.equipArmor, ...swap.equip];
    for (const item of gear) lastUse.set(item.instanceId, position);
    schedule.push({ index: plan.index, position, gear, inherited });
    owned = owned.map(w => {
      const next = swap.equip.find(item => item.slot === w.slot);
      if (!next) return w;
      if (next.instanceId === w.instanceId) return { ...w, characterId, location: "equipped", postmaster: false };
      return w.characterId === characterId && w.location === "equipped" ? { ...w, location: "inventory" } : w;
    });
  }

  const locked = new Set<string>();
  mapItems(inventory, item => {
    if (item.locked) locked.add(item.key);
    return item;
  });
  const finished = new Set<string>();
  const rotation: RotationSlot[] = [];
  const room: SetStaging["room"] = [];
  let simulated = inventory;
  for (const { index, position, gear, inherited } of schedule) {
    const pinned = new Set(locked);
    for (const [id, last] of lastUse) if (!finished.has(id) || last >= position) pinned.add(id);
    const { moves, left } = planGearMoves(simulated, gear, characterId, { ...context, pinned, finished, swapInventory: inventory });
    if (left.length) return blocked(left.map(item => ({ ...item, reason: `Slot ${index + 1} — ${item.reason}` })));
    const gearIds = gear.map(item => item.instanceId);
    const restoreWeapons = inherited.map(w => ({ id: w.instanceId, hash: w.itemHash }));
    rotation.push({ index, gearIds, moves, restoreWeapons });
    room.push(...roomMoves(moves).map(step => ({ ...step, beforeSlot: index })));
    const staged = applySteps(simulated, moves.flatMap(move => move.steps));
    simulated = applyMoves(staged, gearIds.map(itemKey => ({
      itemKey, to: { kind: "character", characterId, equipped: true },
    })));
    // The runner stops at the first unconfirmed save. A matched final has no successor.
    for (const id of gearIds) finished.add(id);
  }
  return { rotation, room, reserved: [...lastUse.keys()], left: [], moves: [] };
}
