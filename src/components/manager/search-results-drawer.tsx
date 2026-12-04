"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDown01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { InventoryItem, ManagerInventory } from "@/lib/inventory/build";
import { characterName, type Landing } from "@/lib/inventory/moves";
import { forEachItem } from "@/lib/inventory/search";
import { ItemTile } from "./item-tile";
import { useManagerActions, useTileMetrics } from "./manager-context";
import { moveAll } from "./move-all";
import { useItemComparator } from "./view-menu";

/** Matches the `gap-2` (8px) spacing between tiles in the results grid. */
const RESULT_GAP_PX = 8;

/**
 * Every item the search matches in one flat list, wherever it lives, in the View
 * menu's sort order. Non-modal like Compare, so a
 * tile opens its details popup over it and the search box stays live behind it.
 */
export function SearchResultsDrawer({
  inventory,
  query,
  matches,
  open,
  onClose,
}: {
  inventory: ManagerInventory;
  query: string;
  matches: ReadonlySet<string> | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer open={open && matches !== null} onOpenChange={(o) => !o && onClose()} swipeDirection="down" modal={false}>
      <DrawerContent
        aria-label="Search results"
        className="d2-sidebar-opaque d2-line rounded-none border border-transparent shadow-none data-[swipe-axis=y]:[--drawer-content-max-height:min(70dvh,48rem)] [--bleed:0px] [--drawer-bleed-background:var(--glass-opaque)]"
        style={{ left: "var(--app-sidebar-width, 0px)" }}
      >
        {matches && <Results inventory={inventory} query={query} matches={matches} onClose={onClose} />}
      </DrawerContent>
    </Drawer>
  );
}

function Results({
  inventory,
  query,
  matches,
  onClose,
}: {
  inventory: ManagerInventory;
  query: string;
  matches: ReadonlySet<string>;
  onClose: () => void;
}) {
  const compare = useItemComparator();
  const actions = useManagerActions();
  const items = useMemo(() => {
    const found: InventoryItem[] = [];
    forEachItem(inventory, (item) => {
      if (matches.has(item.key)) found.push(item);
    });
    return found.sort(compare);
  }, [inventory, matches, compare]);
  const moveTo = (to: Landing) => {
    if (actions) moveAll(actions, items, to);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-foreground/12 flex items-center gap-3 border-b px-4 py-2.5">
        <DrawerTitle className="text-base font-medium">
          {matches.size.toLocaleString()} {matches.size === 1 ? "item" : "items"}
        </DrawerTitle>
        <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">{query}</span>
        {items.length > 0 && actions && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="default" className="ml-auto" />}>
              Move all
              <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Move all to</DropdownMenuLabel>
                {inventory.characters.map((c) => (
                  <DropdownMenuItem key={c.id} onClick={() => moveTo({ kind: "character", characterId: c.id })}>
                    {characterName(c)}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onClick={() => moveTo({ kind: "vault" })}>Vault</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          className={items.length > 0 && actions ? undefined : "ml-auto"}
          aria-label="Close search results"
          onClick={onClose}
        >
          <HugeiconsIcon icon={Cancel01Icon} aria-hidden />
        </Button>
      </div>
      <ResultsGrid items={items} />
    </div>
  );
}

/**
 * The matches in rows of tiles, only the rows near the view mounted. The grid's width
 * is read before the first paint, so nothing is drawn until the tiles per row are known
 * and a broad search never mounts every tile at once.
 */
function ResultsGrid({ items }: { items: readonly InventoryItem[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tiles = useTileMetrics();
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const perRow = width > 0 ? Math.max(1, Math.floor((width + RESULT_GAP_PX) / (tiles.tile + RESULT_GAP_PX))) : 0;
  const rowCount = perRow > 0 ? Math.ceil(items.length / perRow) : 0;
  const rowStride = tiles.height + RESULT_GAP_PX;

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowStride,
    overscan: 4,
  });

  return (
    <div ref={scrollRef} className="d2-scroll min-h-0 flex-1 overflow-auto px-4 py-3">
      {items.length === 0 && <p className="text-muted-foreground text-sm">Nothing matches.</p>}
      <div
        ref={gridRef}
        className="relative w-full"
        style={{ height: Math.max(0, virtualizer.getTotalSize() - RESULT_GAP_PX) }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const start = row.index * perRow;
          const end = Math.min(items.length, start + perRow);
          return (
            <div
              key={row.index}
              className="absolute top-0 left-0 flex w-full gap-2"
              style={{ transform: `translate3d(0, ${row.start}px, 0)` }}
            >
              {items.slice(start, end).map((item) => (
                <ItemTile key={item.key} item={item} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
