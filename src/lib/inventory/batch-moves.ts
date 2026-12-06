// Planning one move for many items (Items' "Move all", a loadout's "Move gear"), each a
// smart move that counts on the ones before it.
import type { InventoryItem, ManagerInventory } from "./build";
import { applySteps, canMove, isThere, locate, type Landing } from "./moves";
import { planSmartMove, type MoveStep, type SmartContext } from "./smart-moves";

export interface PlannedMove {
  item: InventoryItem;
  /** What makes room for it, then its own move. */
  steps: MoveStep[];
}

export interface BatchPlan {
  moves: PlannedMove[];
  /** Items that can't go right now, and why. */
  left: { item: InventoryItem; problem: string }[];
  /** How many never move at all (subclasses, emblems and the like). */
  unmovable: number;
  /** The inventory once `moves` have run. */
  after: ManagerInventory;
}

/**
 * The moves that put each of `items` at `to`, skipping those already there. A full slot
 * sends its least wanted item to the vault, but never one already placed, nor any in
 * `ctx.pinned`. With `easyFirst`, the items that need no room made go before the rest:
 * each one leaving a full vault opens a space there for what the rest push out.
 */
export function planMoves(
  inventory: ManagerInventory,
  items: readonly InventoryItem[],
  to: Landing,
  ctx: SmartContext,
  { easyFirst = false }: { easyFirst?: boolean } = {},
): BatchPlan {
  const out: BatchPlan = { moves: [], left: [], unmovable: 0, after: inventory };
  const pinned = new Set(ctx.pinned);
  let queue = items;
  for (const makeRoom of easyFirst ? [false, true] : [true]) {
    const waiting: InventoryItem[] = [];
    for (const item of queue) {
      const at = locate(out.after, item.key)?.place;
      if (!at || isThere(at, to)) {
        pinned.add(item.key);
        continue;
      }
      if (!canMove(item, at)) {
        out.unmovable++;
        continue;
      }
      const plan = planSmartMove(out.after, item, at, to, { ...ctx, pinned });
      if (plan.ok && (makeRoom || plan.steps.length === 1)) {
        out.moves.push({ item, steps: plan.steps });
        out.after = applySteps(out.after, plan.steps);
        pinned.add(item.key);
      } else if (!makeRoom) {
        waiting.push(item);
      } else if (!plan.ok) {
        out.left.push({ item, problem: plan.problem });
      }
    }
    queue = waiting;
  }
  return out;
}
