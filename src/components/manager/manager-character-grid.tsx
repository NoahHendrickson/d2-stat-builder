"use client";

import { memo, useMemo, useState, type ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CLASS_NAMES, type StatIconMap } from "@/lib/armory/stats";
import { SLOT_ROWS, slotRowsForVaultTab, type SlotRow } from "@/lib/inventory/buckets";
import type { ItemsPagePlan } from "@/lib/inventory/items-page-plan";
import { useVaultTab } from "@/lib/inventory/view-settings";
import type { InventoryItem, ManagerCharacter, ManagerInventory } from "@/lib/inventory/build";
import type { Manifest } from "@/lib/manifest/load";
import { cn } from "@/lib/utils";
import { useStoreSelector } from "@/lib/value-store";
import { SlotCells } from "./slot-cells";
import { CharacterNameplate, PostmasterCell, useCharacterSetup } from "./character-plate";
import { dragStore, usePhoneLayout, usePinnedPlateClass } from "./manager-context";
import { DropZone, useDropTarget } from "./manager-drop-zone";
import { AlignedVault } from "./manager-vault";

/** The phone vault tab's value: never a character id (those are long numbers). */
const VAULT_TAB = "vault";

/**
 * Every character side by side (`all`); one at a time under a tab strip, starting on the
 * one played last (`tabs`); or just the one played last, with no tabs (`current`). Tabs
 * keep all characters mounted. Current keeps only the active drag source hidden if a
 * refresh changes the character being shown, so its tile can still receive dragend.
 * When `aligned`, the vault shares the grid, so each slot starts level with that slot
 * on the characters, and a row is as tall as the taller of the two.
 */
export function InventoryGrid({
  inventory,
  characters: shownCharacters,
  aligned,
  vault,
  vaultAction,
}: {
  /** Current character: its vault armor already cut to that class (vaultForClass). */
  inventory: ManagerInventory;
  characters: Extract<ItemsPagePlan, { kind: "columns" }>["characters"];
  aligned: boolean;
  /** Aligned: a control beside the vault's tabs. */
  vaultAction?: ReactNode;
  /**
   * Phones: the vault as one more tab after the characters, its pane in place of theirs
   * while picked. The tab strip stays pinned over both.
   */
  vault?: { open: boolean; onOpenChange: (open: boolean) => void; pane: ReactNode };
}) {
  const { characters } = inventory;
  const [picked, setPicked] = useState<string | null>(null);
  const compact = shownCharacters !== "all";
  const currentOnly = shownCharacters === "current";
  const shown = (shownCharacters === "tabs" && characters.find((c) => c.id === picked)) || characters[0];
  const columns = {
    gridTemplateColumns: `${compact ? "max-content" : `repeat(${characters.length}, max-content)`}${aligned ? " minmax(0, 1fr)" : ""}`,
  };
  // Nameplate, postmaster, then every slot row: each column spans them all on a subgrid,
  // so rows still line up across characters (and with the vault). Aligned, the vault's
  // title and tabs sit level with the nameplates (compact, a row of character tabs comes
  // first for them to share), and the vault ends with a row for what no character holds.
  // Current character, on the aligned vault's Weapons or Armor tab: just those slots, so
  // they and the vault's tiles both start at the top. (A vault below keeps every slot, or
  // its tabs would jump under the pointer.)
  const vaultTab = useVaultTab();
  const rows = useMemo(
    () => (currentOnly && aligned ? slotRowsForVaultTab(vaultTab) : SLOT_ROWS),
    [currentOnly, aligned, vaultTab],
  );
  // A drag from the visible character or its postmaster needn't re-render this grid.
  const hiddenSourceId = useStoreSelector(
    currentOnly ? dragStore : null,
    (drag) => {
      const place = drag?.place;
      return place && "characterId" in place && place.characterId !== shown?.id ? place.characterId : null;
    },
    null,
  );
  const renderedCharacters = currentOnly
    ? characters.filter((c) => c === shown || c.id === hiddenSourceId)
    : characters;
  // The Armor tab beside every slot: the vault's armor runs from the top, past the weapon
  // slots (a drop anywhere on a character sends it there), not down level with the armor.
  const flowVault = aligned && vaultTab === "armor" && !currentOnly;
  const rowCount = 2 + rows.length;
  const firstRow = aligned && shownCharacters === "tabs" ? 2 : 1;
  /** The tabs row, if any, the characters' rows, then (aligned) the vault's last row. */
  const gridRows = firstRow - 1 + rowCount + (aligned ? 1 : 0);
  const { manifest, statIcons, compare, postmasterCapacity } = useCharacterSetup(inventory);

  const vaultOpen = vault?.open ?? false;
  // Once opened, the vault pane stays mounted, hidden while a character shows: dragging a
  // vault tile onto a character tab switches to that character, and a drag source that
  // unmounts never gets its dragend.
  const [vaultMounted, setVaultMounted] = useState(false);
  if (vaultOpen && !vaultMounted) setVaultMounted(true);
  const tabs = shownCharacters === "tabs" && shown && (
    <Tabs
      value={vaultOpen ? VAULT_TAB : shown.id}
      onValueChange={(id) => {
        vault?.onOpenChange(id === VAULT_TAB);
        if (id !== VAULT_TAB) setPicked(id as string);
      }}
      className={cn(
        "pb-3",
        aligned && "col-[1/-2] row-start-1 self-end",
        // Pinned under the search bar (as the nameplates are on wider screens), filled once
        // something scrolls under it.
        vault && "sticky top-8 z-20 -mx-4 -mt-3 px-4 pt-3 group-data-scrolled/manager:d2-sticky-fill",
      )}
    >
      <TabsList variant="line" aria-label="Characters" className="w-full justify-start">
        {characters.map((c) => (
          <CharacterTab
            key={c.id}
            character={c}
            onPick={() => {
              vault?.onOpenChange(false);
              setPicked(c.id);
            }}
          />
        ))}
        {vault && (
          <TabsTrigger value={VAULT_TAB} className="flex-none px-1.5">
            Vault
          </TabsTrigger>
        )}
      </TabsList>
    </Tabs>
  );

  return (
    <section aria-label={aligned ? "Characters and vault" : "Characters"} className="flex flex-col">
      {!aligned && tabs}
      {vault && vaultMounted && <div className={cn(!vaultOpen && "hidden")}>{vault.pane}</div>}
      <div
        className={cn("grid", vaultOpen && "hidden")}
        style={{
          ...columns,
          // A flowing vault spans the slot rows and the vault's last row; that row is the
          // flexible one, so it grows to fit the vault and the slot rows keep their size.
          ...(flowVault && { gridTemplateRows: `repeat(${gridRows - 1}, auto) 1fr` }),
        }}
      >
        {aligned && tabs}
        {renderedCharacters.map((c) => (
          <CharacterColumn
            key={c.id}
            character={c}
            className={cn(
              "grid grid-rows-subgrid",
              !compact ? "px-4 first:pl-0 last:pr-0" : c !== shown && "hidden",
              compact && aligned && "pr-3",
            )}
            // Span to the grid's end so the nameplate stays pinned down a long vault.
            gridRow={`${firstRow} / ${gridRows + 1}`}
            rows={rows}
            statIcons={statIcons}
            manifest={manifest}
            compare={compare}
            postmasterCapacity={postmasterCapacity}
          />
        ))}
        {aligned && (
          <AlignedVault
            inventory={inventory}
            headerRows={firstRow}
            rowSpan={gridRows}
            rows={rows}
            flow={flowVault}
            action={vaultAction}
          />
        )}
      </div>
    </section>
  );
}

/** One character's column in `InventoryGrid`, memoized so tab switches and single-character edits leave other columns untouched. */
const CharacterColumn = memo(function CharacterColumn({
  character,
  className,
  gridRow,
  rows,
  statIcons,
  manifest,
  compare,
  postmasterCapacity,
}: {
  character: ManagerCharacter;
  className: string;
  gridRow: string;
  rows: readonly SlotRow[];
  statIcons: StatIconMap;
  manifest: Manifest | undefined;
  compare: (a: InventoryItem, b: InventoryItem) => number;
  postmasterCapacity: number;
}) {
  const phone = usePhoneLayout();
  const pinnedPlate = usePinnedPlateClass();
  const owner = CLASS_NAMES[character.classType] ?? "Guardian";
  return (
    // The whole column is one target (padding splits the gap between columns), so a
    // drop anywhere on a character sends the item there.
    <DropZone
      to={{ kind: "character", characterId: character.id }}
      column
      label={owner}
      className={className}
      style={{ gridRow }}
    >
      <CharacterNameplate
        character={character}
        statIcons={statIcons}
        manifest={manifest}
        // Inset like the slot tiles in their drop zones, so the column has one edge.
        className={cn(pinnedPlate, !phone && "px-1")}
      />
      {/* Phones keep the plain cell: the card's frame would push a full line of tiles off screen. */}
      <PostmasterCell
        items={character.postmaster}
        capacity={postmasterCapacity}
        card={!phone}
        owner={owner}
      />
      {/* Weapons, armor, general: no headings, just a wider gap before each group. */}
      {rows.map((slot) => (
        <SlotCells
          key={slot.row.hash}
          characterId={character.id}
          equipped={character.equipped[slot.row.hash]}
          unsorted={character.inventory[slot.row.hash]}
          slot={slot}
          compare={compare}
        />
      ))}
    </DropZone>
  );
});

/**
 * A character's tab in the compact grid. Dragging an item over it switches to that
 * character, so the item can go onto a slot there; dropping on the tab itself sends the
 * item to that character.
 */
function CharacterTab({ character, onPick }: { character: ManagerCharacter; onPick: () => void }) {
  const [over, setOver] = useState(false);
  const { accepts, drop } = useDropTarget({ kind: "character", characterId: character.id });

  return (
    <TabsTrigger
      value={character.id}
      className={cn("flex-none px-1.5", accepts && (over ? "bg-foreground/15" : "bg-foreground/5"))}
      onDragEnter={() => {
        if (dragStore.get()) onPick();
      }}
      onDragOver={(e) => {
        if (!accepts) return;
        setOver(true);
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        drop(e);
      }}
    >
      {CLASS_NAMES[character.classType] ?? "Guardian"}
    </TabsTrigger>
  );
}
