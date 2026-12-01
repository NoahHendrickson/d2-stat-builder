// Auto-persist the armor table's filters + sort to localStorage so a refresh /
// reopen restores them (same best-effort pattern as builder/selection-storage.ts:
// no backend, malformed or stale data falls back to defaults, I/O never throws).
//
// Runtime imports are relative (not `@/`) — the vitest runner has no `@/` alias.
import {
  ARMOR_VERSIONS,
  CUSTOM_ORDER_COLUMNS,
  DEFAULT_SORT,
  FACET_KEYS,
  isCustomOrderColumn,
  isSortKey,
  type CustomOrderColumn,
  type FacetFilters,
  type FacetKey,
  type SortKey,
  type SortLevel,
  type SortState,
  type TableFilters,
  type TuningFilter,
} from "./filters";
import { ARMOR_SLOTS } from "../armory/stats";

export const TABLE_STATE_KEY = "stat-builder:armor-table";
/**
 * v4: each nest level is a discriminated union (`dir` | `custom` with order).
 * v3: `{ key, asc }[]` + parallel `customOrders` map — merged on load.
 * v2: single `{ key, asc }` or null — wrapped into a one-element chain.
 */
export const TABLE_SCHEMA_VERSION = 4;
const LEGACY_SCHEMA_VERSIONS = new Set([2, 3]);

export interface PersistedTableState {
  version: number;
  filters: TableFilters;
  sort: SortState;
}

function storage(): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    // Reading `localStorage` itself can throw in sandboxed / privacy contexts.
    return undefined;
  }
}

/** A stored list's valid entries, each once (anything else in it is dropped). */
const listOf =
  <T>(valid: (x: unknown) => x is T) =>
  (v: unknown): T[] =>
    Array.isArray(v) ? [...new Set(v.filter(valid))] : [];

const isNumber = (x: unknown): x is number => typeof x === "number";
const isString = (x: unknown): x is string => typeof x === "string";
const oneOf =
  <T extends string>(allowed: readonly T[]) =>
  (x: unknown): x is T =>
    (allowed as readonly unknown[]).includes(x);

/** How each facet's stored list is read back. Every facet must be listed. */
const FACET_PARSERS: { [K in FacetKey]: (raw: unknown) => FacetFilters[K] } = {
  classes: listOf(isNumber),
  armorVersions: listOf(oneOf(ARMOR_VERSIONS)),
  setHashes: listOf(isNumber),
  slots: listOf(oneOf(ARMOR_SLOTS)),
  archetypes: listOf(isString),
  tunings: listOf((x): x is TuningFilter => typeof x === "number" || x === "none"),
  tertiaries: listOf(isNumber),
};

const REMOVED_SORT_KEYS = new Set(["slot", "location"]);

type LegacyCustomOrders = Partial<Record<CustomOrderColumn, string[]>>;

function parseLegacyCustomOrders(v: unknown): LegacyCustomOrders {
  if (typeof v !== "object" || v === null) return {};
  const o = v as Record<string, unknown>;
  const out: LegacyCustomOrders = {};
  for (const col of CUSTOM_ORDER_COLUMNS) {
    const list = o[col];
    if (Array.isArray(list) && list.every((s) => typeof s === "string")) {
      out[col] = list;
    }
  }
  return out;
}

function parseSortLevel(
  s: unknown,
  legacyOrders: LegacyCustomOrders,
): SortLevel | null {
  if (typeof s !== "object" || s === null) return null;
  const o = s as Record<string, unknown>;
  if (!isSortKey(o.key) || REMOVED_SORT_KEYS.has(o.key)) return null;
  const key = o.key as SortKey;

  // v4 discriminated union.
  if (o.kind === "custom") {
    if (!isCustomOrderColumn(key)) return null;
    if (!Array.isArray(o.order) || !o.order.every((x) => typeof x === "string")) {
      return null;
    }
    return { key, kind: "custom", order: o.order as string[] };
  }
  if (o.kind === "dir") {
    if (typeof o.asc !== "boolean") return null;
    return { key, kind: "dir", asc: o.asc };
  }

  // v2/v3 `{ key, asc }` — promote to custom when a legacy order exists.
  if (typeof o.asc !== "boolean") return null;
  if (isCustomOrderColumn(key) && legacyOrders[key] !== undefined) {
    return { key, kind: "custom", order: legacyOrders[key]! };
  }
  return { key, kind: "dir", asc: o.asc };
}

/**
 * Parse a nest chain. Accepts v4 unions, v3 `{key,asc}[]` (+ legacy orders),
 * v2 single objects, and null (unsorted).
 */
function parseSort(s: unknown, legacyOrders: LegacyCustomOrders): SortState {
  if (s === null) return [];
  if (Array.isArray(s)) {
    const seen = new Set<SortKey>();
    const out: SortLevel[] = [];
    for (const item of s) {
      const level = parseSortLevel(item, legacyOrders);
      if (!level || seen.has(level.key)) continue;
      seen.add(level.key);
      out.push(level);
    }
    if (out.length > 0) return out;
    return s.length === 0 ? [] : DEFAULT_SORT;
  }
  const level = parseSortLevel(s, legacyOrders);
  if (level) return [level];
  return DEFAULT_SORT;
}

function parseFilters(f: Record<string, unknown>): TableFilters {
  const facets = Object.fromEntries(
    FACET_KEYS.map((k) => [k, FACET_PARSERS[k](f[k])]),
  ) as unknown as FacetFilters;
  return { ...facets, search: typeof f.search === "string" ? f.search : "" };
}

/** Parse + validate a stored string. Returns null on any malformed / stale / corrupt input. */
function parse(raw: string | null): PersistedTableState | null {
  if (!raw) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const o = obj as Record<string, unknown>;
  const version = o.version;
  if (
    version !== TABLE_SCHEMA_VERSION &&
    !LEGACY_SCHEMA_VERSIONS.has(version as number)
  ) {
    return null;
  }
  if (typeof o.filters !== "object" || o.filters === null) return null;

  const filters = parseFilters(o.filters as Record<string, unknown>);
  const legacyOrders =
    version === 2 || version === 3
      ? parseLegacyCustomOrders(o.customOrders)
      : {};
  const sort = parseSort(o.sort, legacyOrders);

  return { version: TABLE_SCHEMA_VERSION, filters, sort };
}

/** Read the stored table state, or null if absent / unreadable / stale / corrupt. */
export function loadTableState(): PersistedTableState | null {
  const s = storage();
  if (!s) return null;
  try {
    return parse(s.getItem(TABLE_STATE_KEY));
  } catch {
    return null;
  }
}

/** Persist the table state (best-effort — quota / security errors are swallowed). */
export function saveTableState(state: PersistedTableState): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(TABLE_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota / security errors — persistence is best-effort.
  }
}
