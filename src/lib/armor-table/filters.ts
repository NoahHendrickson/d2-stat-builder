// Armor-table filter model: every facet is a multi-select — OR within a facet,
// AND across facets, and an empty facet is inactive (no constraint).
//
// Runtime imports are relative (not `@/`) — the vitest runner has no `@/` alias,
// matching the convention in normalize.ts / solve.ts.
import { STAT_ORDER, type ArmorSlot, type StatKey } from "../armory/stats";
import { tokenizeSearchQuery } from "./search";

/** A tuning facet value: a tuned-stat index, or "none" for untunable pieces. */
export type TuningFilter = number | "none";

export const ARMOR_VERSIONS = ["2.0", "3.0"] as const;
/** Armor generation inferred from the tuning socket (same rule as the builder pool). */
export type ArmorVersion = (typeof ARMOR_VERSIONS)[number];

/** The facet selections (search is kept separate so it can be deferred while typing). */
export interface FacetFilters {
  /** classType values (0 Titan, 1 Hunter, 2 Warlock). */
  classes: number[];
  slots: ArmorSlot[];
  setHashes: number[];
  /** Archetype plug names (e.g. "Gunner"). */
  archetypes: string[];
  tunings: TuningFilter[];
  /** Tertiary stat indices (0–5 in STAT_ORDER). */
  tertiaries: number[];
  armorVersions: ArmorVersion[];
}

export type FacetKey = keyof FacetFilters;
/** One option value of a facet (a class number, an archetype name…). */
export type FacetValue<K extends FacetKey> = FacetFilters[K][number];

/** Facets + search: the full filter state as persisted. */
export interface TableFilters extends FacetFilters {
  search: string;
}

/** The piece fields the filters read (structural subset of ArmorPiece). */
export interface FilterablePiece {
  classType: number;
  slot: ArmorSlot;
  setHash?: number;
  archetype?: string;
  tunedStat?: number;
}

/**
 * What each facet reads off a piece (undefined: the piece has no value, so it
 * fails that facet while it's active). Every facet must be listed, so a new one
 * can't be left out of matching. Its key order is the filter menus' order.
 */
const FACET_VALUE: {
  [K in FacetKey]: (piece: FilterablePiece, tertiary: number | undefined) => FacetValue<K> | undefined;
} = {
  classes: (p) => p.classType,
  armorVersions: (p) => (p.tunedStat !== undefined ? "3.0" : "2.0"),
  setHashes: (p) => p.setHash,
  slots: (p) => p.slot,
  archetypes: (p) => p.archetype,
  tunings: (p) => p.tunedStat ?? "none",
  tertiaries: (_, tertiary) => tertiary,
};

/** Every facet, in menu order. */
export const FACET_KEYS = Object.keys(FACET_VALUE) as FacetKey[];

export function emptyFacets(): FacetFilters {
  return Object.fromEntries(FACET_KEYS.map((k) => [k, []])) as unknown as FacetFilters;
}

export function emptyFilters(): TableFilters {
  return { ...emptyFacets(), search: "" };
}

export function hasActiveFilters(f: TableFilters): boolean {
  return (
    tokenizeSearchQuery(f.search).length > 0 ||
    FACET_KEYS.some((k) => f[k].length > 0)
  );
}

/**
 * AND across facets; a piece missing a field (no set, no archetype) fails that
 * facet when it's active. Search isn't a per-piece test (what counts as a match
 * depends on the whole list) — AND this with a searchMatcher predicate.
 */
export function pieceMatchesFilters(
  piece: FilterablePiece,
  tertiary: number | undefined,
  f: FacetFilters,
): boolean {
  return FACET_KEYS.every((k) => {
    const picked: readonly unknown[] = f[k];
    if (picked.length === 0) return true;
    const value = FACET_VALUE[k](piece, tertiary);
    return value !== undefined && picked.includes(value);
  });
}

// --- sorting ---

/** Sort keys that aren't stats. */
export type ColumnKey =
  | "name"
  | "class"
  | "archetype"
  | "tertiary"
  | "tuned"
  | "set"
  | "builds";

/** Stat columns are namespaced ("stat-class") so they can't collide with the class column. */
export type SortKey = ColumnKey | `stat-${StatKey}`;

/** Columns whose values users can custom-order (categorical text columns). */
export const CUSTOM_ORDER_COLUMNS = [
  "class",
  "archetype",
  "tertiary",
  "tuned",
  "set",
] as const;

export type CustomOrderColumn = (typeof CUSTOM_ORDER_COLUMNS)[number];

export function isCustomOrderColumn(key: SortKey): key is CustomOrderColumn {
  return (CUSTOM_ORDER_COLUMNS as readonly string[]).includes(key);
}

/** One level in a nestable sort chain — direction or custom value order. */
export type SortLevel =
  | { key: SortKey; kind: "dir"; asc: boolean }
  | { key: CustomOrderColumn; kind: "custom"; order: string[] };

/** Ordered nest chain (primary → nested → …); empty = unsorted. */
export type SortState = SortLevel[];

export const DEFAULT_SORT: SortState = [
  { key: "name", kind: "dir", asc: true },
];

/** Ascending direction for a level (custom is always top-to-bottom). */
export function sortLevelAsc(level: SortLevel): boolean {
  return level.kind === "custom" ? true : level.asc;
}

const COLUMN_KEYS: ColumnKey[] = [
  "name",
  "class",
  "archetype",
  "tertiary",
  "tuned",
  "set",
  "builds",
];

export const SORT_KEYS = new Set<string>([
  ...COLUMN_KEYS,
  ...STAT_ORDER.map((key) => `stat-${key}`),
]);

export function isSortKey(key: unknown): key is SortKey {
  return typeof key === "string" && SORT_KEYS.has(key);
}
