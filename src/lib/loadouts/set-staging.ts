import type { MoveStep } from "../inventory/smart-moves";
import type { QueryClient } from "@tanstack/react-query";
import { annotationsStore } from "../inventory/annotations";
import { recentlyMoved, requestMoves, moveOps } from "../inventory/move-queue";
import { peekInventory } from "../inventory/use-inventory";
import { planGearMoves, roomMoves, type GearMovePlan } from "./gear-move-plan";
import { spotFor, type GearSpot } from "./known-moves";
import type { SetSlotPlan } from "./slot-match";

export interface SetStaging extends GearMovePlan {
  membershipId?: string;
  reserved: string[];
  room: MoveStep[];
}

/** Simulate the whole set first, including matches. Never displace another set item. */
export function planSetStaging(plans: readonly SetSlotPlan[], characterId: string, queryClient: QueryClient): SetStaging {
  const gear = new Map<string, { instanceId: string; name: string }>();
  let away = false;
  for (const plan of plans) {
    if (plan.kind === "blocked") continue;
    for (const item of plan.gear) {
      gear.set(item.instanceId, item);
      if (item.characterId !== characterId || item.postmaster) away = true;
    }
  }
  const reserved = [...gear.keys()];
  const queued = moveOps.get().some(op => gear.has(op.itemKey));
  if (!away && !queued) return { reserved, room: [], moves: [], left: [] };
  const account = peekInventory(queryClient);
  if (!account) return { reserved, room: [], moves: [],
    left: [{ reason: "Refresh your inventory before moving gear" }] };
  const plan = planGearMoves(account.inventory, [...gear.values()], characterId, {
    annotations: annotationsStore.get(), recent: recentlyMoved(),
  }, true);
  const room = roomMoves(plan.moves);
  return { ...plan, reserved, room, membershipId: account.membershipId };
}

export async function stageSet(plan: SetStaging, queryClient: QueryClient, stop: () => boolean) {
  const spots = new Map<string, GearSpot>();
  if (plan.left.length) return { spots, error: plan.left.map(item => item.name ? `${item.name} — ${item.reason}` : item.reason).join(". ") };
  for (const op of moveOps.get()) {
    if (op.status !== "done" || !plan.reserved.includes(op.itemKey)) continue;
    spots.set(op.itemKey, spotFor(op.to));
  }
  for (const { steps } of plan.moves) {
    if (stop()) return { spots, error: "Stopped while moving gear" };
    const result = await requestMoves(steps, { queryClient, membershipId: plan.membershipId }, { notify: false });
    for (const { item, to } of steps.slice(0, result.ok ? steps.length : result.done)) {
      if (item.instanceId) spots.set(item.instanceId, spotFor(to));
    }
    // A partial hop is journalled by move-queue. Later moves depend on it,
    // so stop the run and let the next check reconcile the queue with the profile.
    if (!result.ok) return { spots, error: result.message };
  }
  return { spots };
}
