"use client";

import { annotationsStore } from "@/lib/inventory/annotations";
import type { InventoryItem } from "@/lib/inventory/build";
import { planMoves } from "@/lib/inventory/batch-moves";
import type { Landing } from "@/lib/inventory/moves";
import { recentlyMoved } from "@/lib/inventory/move-queue";
import { toast } from "@/lib/toast";
import type { ManagerActions } from "./manager-context";

const plural = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

/** Move each item that can go, making room as needed (see planMoves). One toast for the batch. */
export function moveAll(actions: ManagerActions, items: readonly InventoryItem[], to: Landing): void {
  const { moves, left, unmovable } = planMoves(actions.inventory(), items, to, {
    annotations: annotationsStore.get(),
    recent: recentlyMoved(),
  });
  const runs = moves.map(({ steps }) => actions.runSteps(steps, false));
  const skipped = left.length;
  const noRoom = "No room could be made, or they can't go there";
  if (runs.length === 0) {
    if (skipped === 0) toast.info(unmovable === items.length ? "None of these can be moved" : "Everything is already there");
    else toast.error(`Couldn't move ${plural(skipped)}`, noRoom);
    return;
  }
  // A spinner until every move is done, then the tally.
  const pending = toast.loading(`Moving ${plural(runs.length)}`);
  void Promise.all(runs).then((outcomes) => {
    const failed = outcomes.filter((o) => !o.ok);
    const why = failed[0] && !failed[0].ok ? failed[0].message : noRoom;
    const moved = outcomes.length - failed.length;
    if (moved === 0) pending.error(`Couldn't move ${plural(failed.length + skipped)}`, why);
    else if (failed.length + skipped === 0) pending.success(`Moved ${plural(moved)}`);
    else pending.warning(`Moved ${moved} of ${plural(outcomes.length + skipped)}`, why);
  });
}
