"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createValueStore, useStoreValue, type ValueStore } from "@/lib/value-store";
import { CLASS_NAMES } from "@/lib/armory/stats";
import { currentCharacter, type InventoryItem, type ManagerInventory } from "@/lib/inventory/build";
import { requestLock } from "@/lib/inventory/lock-queue";
import { annotationsStore } from "@/lib/inventory/annotations";
import { recentlyMoved, requestMoves } from "@/lib/inventory/move-queue";
import { planSmartMove, type MoveStep, type SmartPlan } from "@/lib/inventory/smart-moves";
import { toast, type PendingToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { loadViewSettings, useViewSettings } from "@/lib/inventory/view-settings";
import { currentCharacterOnly, vaultForClass } from "@/lib/inventory/vault-for-class";
import { CharacterColumnsMenu } from "./items-settings";
import {
  canMove,
  locate,
  type Landing,
  type Place,
} from "@/lib/inventory/moves";
import { CompareDrawer } from "./compare-drawer";
import { ItemDetails, type ItemDetailsTarget } from "./item-details";
import { FarmingBanner, FarmingRunner } from "./farming";
import { ManagerSearch } from "./manager-search";
import {
  ManagerActionsContext,
  ManagerLayoutContext,
  dragStore,
  type ManagerActions,
  type ManagerLayout,
} from "./manager-context";
import { desktopTileMetrics, phoneTileMetrics } from "@/lib/inventory/vault-layout";
import { itemsPagePlan, type ItemsPagePlan } from "@/lib/inventory/items-page-plan";
import { usePhoneWidth, useTouchFirst } from "@/lib/use-min-width";
import { characterDropStore } from "./manager-drop-zone";
import { CharacterRows } from "./character-rows";
import { InventoryGrid } from "./manager-character-grid";
import { VaultPane } from "./manager-vault";

/** Phone tiles before the page is first measured (it is before the first paint). */
const UNMEASURED_PHONE_PX = 360;
/** Last measured container width across remounts so revisiting /manager skips the blank pass. */
let lastLayoutWidth = 0;

/**
 * The inventory manager: a row per character, laid out like the game's character screen
 * (see CharacterRows), and the vault beside them in a pane of its own that stays put as
 * the page scrolls, or below them when there's no room. Narrow screens show one character
 * at a time. The legacy layout (picked in the search bar's settings) has the characters
 * side by side in columns instead, the vault beside them level with their slots (see
 * itemsPagePlan). Drag a tile onto a slot, a character, or the vault to move it; click it
 * for its details and moves.
 */
export function ManagerView({
  inventory,
  membershipId,
}: {
  inventory: ManagerInventory;
  membershipId: string | undefined;
}) {
  const queryClient = useQueryClient();
  const latest = useRef(inventory);
  useEffect(() => {
    latest.current = inventory;
  }, [inventory]);

  const [menuStore] = useState(() => createValueStore<ItemDetailsTarget | null>(null));
  const [comparingStore] = useState(() => createValueStore<string | null>(null));
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(() => lastLayoutWidth);
  // The saved layout, read before the first layout decision (the measure below) so a
  // character-rows user never mounts the default layout first.
  useLayoutEffect(loadViewSettings, []);
  useLayoutEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    const measure = () => {
      // Hidden along with its view (the router keeps recent views mounted): keep what it had.
      if (el.clientWidth === 0) return;
      lastLayoutWidth = el.clientWidth;
      setLayoutWidth(el.clientWidth);
    };
    // Now, before paint, so a phone's first frame already has its tile size.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Phones: tiles sized to fill the width, and the vault behind a tab of its own instead
  // of below every character slot.
  const phone = usePhoneWidth();
  const view = useViewSettings();
  // Only a phone's tiles follow the width: a desktop resize keeps the same layout object,
  // so tiles and vault lines don't re-render for it.
  const phoneWidth = phone ? layoutWidth || UNMEASURED_PHONE_PX : 0;
  const layout = useMemo<ManagerLayout>(
    () => ({
      phone,
      tiles: phone ? phoneTileMetrics(phoneWidth) : desktopTileMetrics(view.tileSize),
    }),
    [phone, phoneWidth, view.tileSize],
  );
  // Touch can't drag a tile, so its details offer the moves as buttons.
  const touch = useTouchFirst();
  const plan = itemsPagePlan({
    phone,
    layout: view.layout,
    characterColumns: view.characterColumns,
    width: layoutWidth,
    tiles: layout.tiles,
  });
  // Current character: the one character shown (the last played), and the vault's armor
  // cut to its class. Search counts and acts on just that, with the other characters'
  // gear left out too (they stay as places to move matches to).
  const current =
    plan?.kind === "columns" && plan.characters === "current" ? currentCharacter(inventory) : undefined;
  const shownInventory = useMemo(
    () => (current ? vaultForClass(inventory, current.classType) : inventory),
    [inventory, current],
  );
  const searchedInventory = useMemo(
    () => (current ? currentCharacterOnly(inventory, current.id) : inventory),
    [inventory, current],
  );
  const [vaultOpen, setVaultOpen] = useState(false);
  const vaultTab = useMemo(
    () => ({ open: vaultOpen, onOpenChange: setVaultOpen }),
    [vaultOpen],
  );

  const actions = useMemo<ManagerActions>(() => {
    /** Queue a plan, naming where it goes in its toast. */
    const run = (steps: readonly MoveStep[], notify?: PendingToast | false) =>
      requestMoves(
        steps,
        { queryClient, membershipId },
        { where: landingName(latest.current, steps[steps.length - 1]?.to), notify },
      );
    return {
      inventory: () => latest.current,
      // Opening the item that's already open closes it.
      open: (item, anchor) => {
        const cur = menuStore.get();
        menuStore.set(
          cur?.key === item.key && cur.anchor === anchor ? null : { key: item.key, anchor },
        );
      },
      dragStart: (item) => {
        const found = locate(latest.current, item.key);
        if (!found || !canMove(found.item, found.place)) return false;
        menuStore.set(null);
        dragStore.set(found);
        return true;
      },
      dragEnd: () => {
        dragStore.set(null);
        characterDropStore.set(null);
      },
      problem: (item, place, to) => {
        const plan = smartPlan(latest.current, item, place, to);
        return plan.ok ? null : plan.problem;
      },
      move: (item, place, to) => {
        const plan = smartPlan(latest.current, item, place, to);
        if (!plan.ok) {
          toast.error(`Can't move ${item.name}`, plan.problem);
          return;
        }
        void run(plan.steps);
      },
      runSteps: (steps, notify) => run(steps, notify),
      quickEquip: (item) => {
        // Double-click: equip on the character played last (DIM's shortcut).
        menuStore.set(null);
        const found = locate(latest.current, item.key);
        const character = currentCharacter(latest.current);
        if (!found || !character) return;
        const { place } = found;
        if (place.kind === "character" && place.equipped && place.characterId === character.id) return;
        const to = { kind: "character", characterId: character.id, equipped: true } as const;
        const plan = smartPlan(latest.current, found.item, place, to);
        if (!plan.ok) {
          toast.error(`Can't equip ${item.name}`, plan.problem);
          return;
        }
        void run(plan.steps);
      },
      lock: (items, locked) =>
        requestLock(latest.current, items, locked, { queryClient, membershipId }),
      compare: (item) => {
        menuStore.set(null);
        comparingStore.set(item.name);
      },
    };
  }, [queryClient, membershipId, menuStore, comparingStore]);

  const closeMenu = useCallback(() => menuStore.set(null), [menuStore]);
  const closeCompare = useCallback(() => comparingStore.set(null), [comparingStore]);
  const lockOne = useCallback(
    (item: InventoryItem, locked: boolean) => actions.lock([item], locked),
    [actions],
  );

  return (
    <ManagerActionsContext.Provider value={actions}>
      <FarmingRunner inventory={inventory} />
      <div className="flex flex-col gap-4">
        {/* Pinned over the page as it scrolls (the page's top padding counts toward a sticky
            offset, hence -top-6); filled once there's something under it. */}
        <div className="sticky -top-6 z-30 -mx-4 -mt-6 transition-colors group-data-scrolled/manager:d2-sticky-fill lg:-mx-6">
          <ManagerSearch
            inventory={searchedInventory}
            // Phones lay out the same either way, so the layout setting stays off them.
            layoutMenu={plan != null && plan.kind !== "phone"}
          />
        </div>
        <FarmingBanner inventory={inventory} />
        <ManagerLayoutContext value={layout}>
          <div
            ref={layoutRef}
            className={cn(
              "flex gap-6",
              plan?.kind === "rows" && plan.vault === "beside" ? "items-start" : "flex-col",
            )}
          >
            {plan && (
              <PlannedLayout
                plan={plan}
                inventory={shownInventory}
                vaultTab={vaultTab}
              />
            )}
          </div>
        </ManagerLayoutContext>
      </div>
      <ItemDetailsHost
        store={menuStore}
        inventory={inventory}
        onClose={closeMenu}
        onLock={lockOne}
        onCompare={actions.compare}
        sheet={phone}
        moves={phone || touch}
      />
      <CompareDrawerHost
        store={comparingStore}
        inventory={inventory}
        onClose={closeCompare}
      />
    </ManagerActionsContext.Provider>
  );
}

/** Subscribes to `menuStore` so clicking any item tile doesn't re-render ManagerView. */
function ItemDetailsHost({
  store,
  inventory,
  onClose,
  onLock,
  onCompare,
  sheet,
  moves,
}: {
  store: ValueStore<ItemDetailsTarget | null>;
  inventory: ManagerInventory;
  onClose: () => void;
  onLock: (item: InventoryItem, locked: boolean) => void;
  onCompare: (item: InventoryItem) => void;
  sheet: boolean;
  moves: boolean;
}) {
  const target = useStoreValue(store);
  return (
    <ItemDetails
      inventory={inventory}
      target={target}
      onClose={onClose}
      onLock={onLock}
      onCompare={onCompare}
      sheet={sheet}
      moves={moves}
    />
  );
}

/** Subscribes to `comparingStore` so opening Compare doesn't re-render ManagerView. */
function CompareDrawerHost({
  store,
  inventory,
  onClose,
}: {
  store: ValueStore<string | null>;
  inventory: ManagerInventory;
  onClose: () => void;
}) {
  const name = useStoreValue(store);
  return <CompareDrawer inventory={inventory} name={name} onClose={onClose} />;
}

/** The characters and the vault, as `plan` lays them out. */
const PlannedLayout = memo(function PlannedLayout({
  plan,
  inventory,
  vaultTab,
}: {
  plan: ItemsPagePlan;
  inventory: ManagerInventory;
  /** Phones: whether the Vault tab is picked. */
  vaultTab: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
  switch (plan.kind) {
    case "rows":
      return (
        <>
          <CharacterRows inventory={inventory} />
          {plan.vault === "beside" ? (
            <VaultAside inventory={inventory} />
          ) : (
            <VaultPane inventory={inventory} placement="below-rows" />
          )}
        </>
      );
    case "columns": {
      const menu = plan.characterMenu ? <CharacterColumnsMenu /> : undefined;
      return (
        <>
          <InventoryGrid
            inventory={inventory}
            characters={plan.characters}
            aligned={plan.vault === "aligned"}
            vaultAction={menu}
          />
          {plan.vault === "below" && (
            <VaultPane inventory={inventory} placement="below-columns" action={menu} />
          )}
        </>
      );
    }
    case "phone":
      return (
        <InventoryGrid
          inventory={inventory}
          characters="tabs"
          aligned={false}
          vault={{ ...vaultTab, pane: <VaultPane inventory={inventory} placement="tab" /> }}
        />
      );
  }
});

/**
 * The vault beside the characters: pinned under the search bar and scrolled on its own, so
 * any vault item can be dragged to any character in view. Its header pins to the pane's
 * top, filled once tiles scroll under it.
 */
function VaultAside({ inventory }: { inventory: ManagerInventory }) {
  return (
    <aside
      className="group/vault d2-scroll sticky top-8 max-h-[calc(100dvh-5rem)] min-w-0 flex-1 overflow-y-auto overscroll-contain"
      onScroll={(e) => e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollTop > 0)}
    >
      <VaultPane inventory={inventory} placement="beside-rows" />
    </aside>
  );
}

/** "your Warlock" or "the vault", for toasts. */
function landingName(inventory: ManagerInventory, to: Landing | undefined): string | undefined {
  if (!to) return undefined;
  if (to.kind === "vault") return "the vault";
  const character = inventory.characters.find((c) => c.id === to.characterId);
  return `your ${character ? (CLASS_NAMES[character.classType] ?? "Guardian") : "character"}`;
}

/** The moves that get `item` to `to`, making room on the way (see smart-moves.ts). */
function smartPlan(
  inventory: ManagerInventory,
  item: InventoryItem,
  place: Place,
  to: Landing,
): SmartPlan {
  return planSmartMove(inventory, item, place, to, {
    annotations: annotationsStore.get(),
    recent: recentlyMoved(),
  });
}
