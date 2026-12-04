"use client";

// How the manager orders items within a slot (a chain of sort keys, like DIM's sort
// settings) and how it groups each vault row. Kept in localStorage; bad data reads as
// SAVED_VIEW_FALLBACK.
import { useSyncExternalStore } from "react";
import { CLASS_NAMES } from "@/lib/armory/stats";
import { browserPredates } from "@/lib/browser-since";
import { createValueStore } from "@/lib/value-store";
import { ANY_CLASS } from "./buckets";
import type { Annotations, ItemTag } from "./annotations";
import type { InventoryItem } from "./build";

export const SORT_KEYS = [
  "rarity",
  "power",
  "name",
  "type",
  "tag",
  "masterwork",
  "tier",
  "element",
  "ammo",
] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_LABELS: Record<SortKey, string> = {
  rarity: "Rarity",
  power: "Power",
  name: "Name",
  type: "Type",
  tag: "Tag",
  masterwork: "Masterworked",
  tier: "Gear tier",
  element: "Element",
  ammo: "Ammo",
};

type GroupKeys = ["none", "class", "type", "rarity", "element", "ammo", "tier"];
export type GroupKey = GroupKeys[number];

/** The groupings that split a vault weapon row usefully: weapons are for any class. */
export const WEAPON_GROUP_KEYS = ["none", "type", "element", "ammo", "rarity", "tier"] as const satisfies readonly GroupKey[];
export type WeaponGroupKey = (typeof WEAPON_GROUP_KEYS)[number];
/**
 * The groupings that split a vault armor row usefully. Armor has no ammo or element, and
 * a row's pieces all share a type (it's one slot).
 */
export const ARMOR_GROUP_KEYS = ["none", "class", "rarity", "tier"] as const satisfies readonly GroupKey[];
export type ArmorGroupKey = (typeof ARMOR_GROUP_KEYS)[number];

export const GROUP_LABELS: Record<GroupKey, string> = {
  none: "None",
  class: "Class",
  type: "Type",
  rarity: "Rarity",
  element: "Element",
  ammo: "Ammo",
  tier: "Gear tier",
};

/** Which part of the vault is shown: everything, or only its weapons or armor. */
export const VAULT_TABS = ["all", "weapons", "armor"] as const;
export type VaultTab = (typeof VAULT_TABS)[number];

export const VAULT_TAB_LABELS: Record<VaultTab, string> = { all: "All", weapons: "Weapons", armor: "Armor" };

/**
 * How the Items page lays out the characters: a row each, like the game's character screen,
 * or the legacy columns side by side with the vault aligned to their slots.
 */
export const ITEMS_LAYOUTS = ["rows", "legacy"] as const;
export type ItemsLayout = (typeof ITEMS_LAYOUTS)[number];

/**
 * Legacy columns, when there's room for every character side by side: all of them, or
 * just the current (last-played) character, with no tabs, giving the vault the rest of
 * the width. Narrower, legacy shows one character at a time under tabs either way.
 */
export const CHARACTER_COLUMNS = ["current", "all"] as const;
export type CharacterColumns = (typeof CHARACTER_COLUMNS)[number];

/** How big the Items page draws its tiles on wider screens (phones size them to fit). */
export const TILE_SIZES = ["large", "medium", "small"] as const;
export type TileSize = (typeof TILE_SIZES)[number];

export interface ViewSettings {
  /** Sort keys in priority order; name always breaks the last tie. */
  sort: SortKey[];
  /** How each vault weapon row splits into groups. */
  weaponGroup: WeaponGroupKey;
  /** How each vault armor row splits into groups. */
  armorGroup: ArmorGroupKey;
  vaultTab: VaultTab;
  layout: ItemsLayout;
  characterColumns: CharacterColumns;
  tileSize: TileSize;
  /** Every ornamented item shows its ornament's art, not just exotic weapons. */
  showOrnaments: boolean;
}

/** What a new browser gets, with nothing saved. */
export const DEFAULT_VIEW: ViewSettings = {
  sort: ["rarity", "power", "name"],
  weaponGroup: "type",
  armorGroup: "class",
  vaultTab: "all",
  layout: "legacy",
  characterColumns: "all",
  tileSize: "large",
  showOrnaments: false,
};

/** The day legacy columns became the default layout (before, it was character rows). */
const LEGACY_DEFAULT_SINCE = "2026-11-04";

/**
 * What a saved view's missing or unreadable fields read as, and the view of a browser
 * that used the app before legacy columns became the default but never saved one. All of
 * them predate the switch, so they keep character rows.
 */
export const SAVED_VIEW_FALLBACK: ViewSettings = { ...DEFAULT_VIEW, layout: "rows" };

/**
 * `view` with its sort and grouping back to the defaults. Page preferences (the vault tab,
 * the layout, how many columns, the tile size, whether tiles show ornaments) are left
 * alone: listing what resets means a preference added later can't get reset along with
 * them by accident.
 */
export function resetSortAndGrouping(view: ViewSettings): ViewSettings {
  const { sort, weaponGroup, armorGroup } = DEFAULT_VIEW;
  return { ...view, sort, weaponGroup, armorGroup };
}

const STORAGE_KEY = "stat-builder:manager-view:v1";
const TAG_ORDER: Record<ItemTag | "none", number> = {
  favorite: 0,
  keep: 1,
  none: 2,
  infuse: 3,
  junk: 4,
  archive: 5,
};
const ELEMENT_ORDER = ["kinetic", "arc", "solar", "void", "stasis", "strand", "prismatic"];
const TIER_NAMES: Record<number, string> = { 6: "Exotic", 5: "Legendary", 4: "Rare", 3: "Uncommon", 2: "Common" };
const AMMO_NAMES: Record<number, string> = { 1: "Primary", 2: "Special", 3: "Heavy" };

/** `value` when it's one of `list`, otherwise `fallback`. */
function oneOf<T>(list: readonly T[], value: unknown, fallback: T): T {
  return (list as readonly unknown[]).includes(value) ? (value as T) : fallback;
}

/**
 * The saved settings. With none saved, the defaults for a browser new since legacy columns
 * became the default (`newBrowser`), otherwise SAVED_VIEW_FALLBACK.
 */
export function parseViewSettings(raw: string | null, newBrowser: boolean): ViewSettings {
  if (!raw) return newBrowser ? DEFAULT_VIEW : SAVED_VIEW_FALLBACK;
  try {
    // vaultGroup: the one setting for every row, before weapons and armor split.
    const v = JSON.parse(raw) as Partial<Record<keyof ViewSettings | "vaultGroup", unknown>>;
    const sort = Array.isArray(v.sort)
      ? [...new Set(v.sort.filter((k): k is SortKey => (SORT_KEYS as readonly unknown[]).includes(k)))]
      : SAVED_VIEW_FALLBACK.sort;
    return {
      sort,
      weaponGroup: oneOf(WEAPON_GROUP_KEYS, v.weaponGroup, SAVED_VIEW_FALLBACK.weaponGroup),
      armorGroup: oneOf(ARMOR_GROUP_KEYS, v.armorGroup, oneOf(ARMOR_GROUP_KEYS, v.vaultGroup, SAVED_VIEW_FALLBACK.armorGroup)),
      vaultTab: oneOf(VAULT_TABS, v.vaultTab, SAVED_VIEW_FALLBACK.vaultTab),
      layout: oneOf(ITEMS_LAYOUTS, v.layout, SAVED_VIEW_FALLBACK.layout),
      characterColumns: oneOf(CHARACTER_COLUMNS, v.characterColumns, SAVED_VIEW_FALLBACK.characterColumns),
      tileSize: oneOf(TILE_SIZES, v.tileSize, SAVED_VIEW_FALLBACK.tileSize),
      showOrnaments: typeof v.showOrnaments === "boolean" ? v.showOrnaments : SAVED_VIEW_FALLBACK.showOrnaments,
    };
  } catch {
    return SAVED_VIEW_FALLBACK;
  }
}

export const viewSettings = createValueStore<ViewSettings>(DEFAULT_VIEW);

function sameViewSettings(a: ViewSettings, b: ViewSettings): boolean {
  return (
    a.weaponGroup === b.weaponGroup &&
    a.armorGroup === b.armorGroup &&
    a.vaultTab === b.vaultTab &&
    a.layout === b.layout &&
    a.characterColumns === b.characterColumns &&
    a.tileSize === b.tileSize &&
    a.showOrnaments === b.showOrnaments &&
    a.sort.length === b.sort.length &&
    a.sort.every((k, i) => k === b.sort[i])
  );
}

/** Read the saved settings (call once the page is in the browser). */
export function loadViewSettings() {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Blocked storage: no telling whether this browser is new, so it keeps what it had.
    if (!sameViewSettings(viewSettings.get(), SAVED_VIEW_FALLBACK)) {
      viewSettings.set(SAVED_VIEW_FALLBACK);
    }
    return;
  }
  const next = parseViewSettings(raw, !browserPredates(LEGACY_DEFAULT_SINCE));
  // Guard against <Activity> route revisits re-running useLayoutEffect and notifying
  // every vault/character subscriber with a fresh structurally-equal object.
  if (!sameViewSettings(viewSettings.get(), next)) {
    viewSettings.set(next);
  }
}

export function setViewSettings(next: ViewSettings) {
  viewSettings.set(next);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Blocked storage: the setting holds for this session.
  }
}

/** Just the "Show ornaments" setting, so a tile re-renders only when that changes. */
export function useShowOrnaments(): boolean {
  return useSyncExternalStore(
    viewSettings.subscribe,
    () => viewSettings.get().showOrnaments,
    () => DEFAULT_VIEW.showOrnaments,
  );
}

export function useViewSettings(): ViewSettings {
  return useSyncExternalStore(viewSettings.subscribe, viewSettings.get, () => DEFAULT_VIEW);
}

type Compare = (a: InventoryItem, b: InventoryItem) => number;

const elementRank = (i: InventoryItem) => {
  const at = i.element ? ELEMENT_ORDER.indexOf(i.element) : -1;
  return at < 0 ? ELEMENT_ORDER.length : at;
};

function comparer(key: SortKey, annotations: Annotations): Compare {
  switch (key) {
    case "rarity":
      return (a, b) => b.tierType - a.tierType;
    case "power":
      return (a, b) => (b.power ?? 0) - (a.power ?? 0);
    case "name":
      return (a, b) => a.name.localeCompare(b.name);
    case "type":
      return (a, b) => a.typeName.localeCompare(b.typeName);
    case "tag": {
      const rank = (i: InventoryItem) =>
        TAG_ORDER[(i.instanceId ? annotations[i.instanceId]?.tag : undefined) ?? "none"];
      return (a, b) => rank(a) - rank(b);
    }
    case "masterwork":
      return (a, b) => Number(b.masterworked) - Number(a.masterworked);
    case "tier":
      return (a, b) => (b.gearTier ?? 0) - (a.gearTier ?? 0);
    case "element":
      return (a, b) => elementRank(a) - elementRank(b);
    case "ammo":
      return (a, b) => (a.ammoType ?? 9) - (b.ammoType ?? 9);
  }
}

/** One comparator for the whole chain, with the name as the final tiebreak. */
export function itemComparator(sort: readonly SortKey[], annotations: Annotations): Compare {
  const chain = [...sort, ...(sort.includes("name") ? [] : (["name"] as const))].map((k) =>
    comparer(k, annotations),
  );
  return (a, b) => {
    for (const compare of chain) {
      const d = compare(a, b);
      if (d !== 0) return d;
    }
    return 0;
  };
}

export interface ItemGroup {
  key: string;
  /** Shown above the group; undefined when the row has only one group. */
  label?: string;
  items: InventoryItem[];
}

function groupOf(key: GroupKey, item: InventoryItem): { id: string; label: string; rank: number } {
  switch (key) {
    case "class":
      return item.classType === ANY_CLASS
        ? { id: "any", label: "Any class", rank: 3 }
        : { id: String(item.classType), label: CLASS_NAMES[item.classType] ?? "Unknown", rank: item.classType };
    case "type":
      return { id: item.typeName, label: item.typeName || "Other", rank: 0 };
    case "rarity":
      return { id: String(item.tierType), label: TIER_NAMES[item.tierType] ?? "Other", rank: -item.tierType };
    case "element":
      return {
        id: item.element ?? "none",
        label: item.element ? item.element[0]!.toUpperCase() + item.element.slice(1) : "No element",
        rank: elementRank(item),
      };
    case "ammo":
      return { id: String(item.ammoType ?? 0), label: AMMO_NAMES[item.ammoType ?? 0] ?? "No ammo", rank: item.ammoType ?? 9 };
    case "tier":
      return {
        id: String(item.gearTier ?? 0),
        label: item.gearTier ? `Tier ${item.gearTier}` : "No tier",
        rank: -(item.gearTier ?? 0),
      };
    case "none":
      return { id: "all", label: "", rank: 0 };
  }
}

/** Split a sorted row into groups (in a fixed order), each keeping the sort. */
export function groupItems(items: readonly InventoryItem[], key: GroupKey): ItemGroup[] {
  const groups = new Map<string, { label: string; rank: number; items: InventoryItem[] }>();
  for (const item of items) {
    const g = groupOf(key, item);
    const group = groups.get(g.id) ?? { label: g.label, rank: g.rank, items: [] };
    group.items.push(item);
    groups.set(g.id, group);
  }
  const out = [...groups.entries()]
    .sort(([ia, a], [ib, b]) => a.rank - b.rank || ia.localeCompare(ib))
    .map(([id, g]) => ({ key: id, label: g.label, items: g.items }));
  if (out.length <= 1) return out.map((g) => ({ key: g.key, items: g.items }));
  return out;
}
