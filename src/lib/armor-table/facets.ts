// The armor table's filter facets' labels and options: the toolbar menus, its cascade
// menu and the column header filters all render a facet from this. Which facets exist
// (and their order) is FACET_KEYS in filters.ts.
//
// Runtime imports are relative (not `@/`) — the vitest runner has no `@/` alias.
import {
  ARMOR_SLOTS,
  CLASS_NAMES,
  SLOT_LABELS,
  STAT_DISPLAY_ORDER,
  STAT_LABELS,
  STAT_ORDER,
  type ArmorSlot,
} from "../armory/stats";
import type { ArmorVersion, FacetKey, TuningFilter } from "./filters";
import type { FilterOption } from "./pinned";

export const CLASS_OPTIONS: FilterOption<number>[] = [0, 1, 2].map((c) => ({
  value: c,
  label: CLASS_NAMES[c],
}));

export const SLOT_OPTIONS: FilterOption<ArmorSlot>[] = ARMOR_SLOTS.map((slot) => ({
  value: slot,
  label: SLOT_LABELS[slot],
}));

export const ARMOR_VERSION_OPTIONS: FilterOption<ArmorVersion>[] = [
  { value: "3.0", label: "Armor 3.0" },
  { value: "2.0", label: "Armor 2.0" },
];

export const STAT_FILTER_OPTIONS: FilterOption<number>[] =
  STAT_DISPLAY_ORDER.map((key) => ({
    value: STAT_ORDER.indexOf(key),
    label: STAT_LABELS[key],
  }));

export const TUNING_FILTER_OPTIONS: FilterOption<TuningFilter>[] = [
  ...STAT_FILTER_OPTIONS,
  { value: "none", label: "Not tunable" },
];

/** How each facet's menu reads. */
export const FACETS: Record<FacetKey, { label: string; allLabel: string }> = {
  classes: { label: "Class", allLabel: "All classes" },
  armorVersions: { label: "Armor", allLabel: "All armor" },
  setHashes: { label: "Set", allLabel: "All sets" },
  slots: { label: "Slot", allLabel: "All slots" },
  archetypes: { label: "Archetype", allLabel: "All archetypes" },
  tunings: { label: "Tuning", allLabel: "Any tuning" },
  tertiaries: { label: "Tertiary", allLabel: "Any tertiary" },
};
