"use client";

import { memo, useMemo } from "react";
import type { BucketRow, SlotRow } from "@/lib/inventory/buckets";
import type { InventoryItem } from "@/lib/inventory/build";
import { ROW_INVENTORY_COLUMNS } from "@/lib/inventory/items-page-plan";
import { CHARACTER_SLOTS } from "@/lib/inventory/moves";
import { cn } from "@/lib/utils";
import { EmptyTile, ItemTile } from "./item-tile";
import { usePhoneLayout, useTileMetrics } from "./manager-context";
import { DropZone } from "./manager-drop-zone";

/** A slot on the character screen, either side of the middle gap. */
export interface GridSlot {
  row: BucketRow;
  line: number;
  side: "left" | "right";
}

/** The equipped item and the rest of its slot, each a separate drop target. */
export const SlotCells = memo(function SlotCells({
  characterId,
  equipped,
  unsorted,
  slot,
  compare,
}: {
  characterId: string;
  equipped: InventoryItem | undefined;
  unsorted: readonly InventoryItem[] | undefined;
  slot: SlotRow | GridSlot;
  compare: (a: InventoryItem, b: InventoryItem) => number;
}) {
  const items = useMemo(() => [...(unsorted ?? [])].sort(compare), [unsorted, compare]);
  const empty = Math.max(0, CHARACTER_SLOTS - items.length);
  const tiles = useTileMetrics();
  const { row } = slot;
  const inRow = "line" in slot;
  const left = inRow && slot.side === "left";
  const phone = usePhoneLayout() && !inRow;
  // Phone columns fill the available width and have no drag padding.
  const cols = phone ? tiles.cols - 1 : ROW_INVENTORY_COLUMNS;
  const cells = (
    <>
      <DropZone
        to={{ kind: "character", characterId, equipped: true }}
        bucket={row.hash}
        label={inRow ? `${row.label}, equipped` : undefined}
        className={cn("self-start p-1", phone && "p-0")}
        style={inRow ? { gridRow: slot.line, gridColumn: left ? 2 : 4 } : undefined}
      >
        {equipped ? <ItemTile item={equipped} /> : <EmptyTile />}
      </DropZone>
      <DropZone
        to={{ kind: "character", characterId }}
        bucket={row.hash}
        label={inRow ? row.label : undefined}
        className={cn(
          "grid content-start",
          inRow && "self-start",
          phone ? "p-0" : "p-1",
          inRow && "*:[direction:ltr]",
        )}
        style={{
          ...(inRow && { gridRow: slot.line, gridColumn: left ? 1 : 5 }),
          gridTemplateColumns: `repeat(${cols}, ${tiles.tile}px)`,
          gap: tiles.gap,
          // Keep the first item next to the equipped tile on both sides of the screen.
          direction: left ? "rtl" : undefined,
        }}
      >
        {items.map((item) => (
          <ItemTile key={item.key} item={item} />
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <EmptyTile key={i} />
        ))}
      </DropZone>
    </>
  );

  // Character rows place both zones directly on the grid. Columns keep them
  // together at the top of a slot that can grow with the vault beside it.
  if (inRow) return cells;
  return (
    <div
      className={cn("flex items-start", !phone && "justify-between", slot.groupStart && "pt-5")}
      style={{ columnGap: phone ? tiles.gap * 2 : tiles.gap, paddingBottom: tiles.gap }}
      aria-label={row.label}
    >
      {cells}
    </div>
  );
});
