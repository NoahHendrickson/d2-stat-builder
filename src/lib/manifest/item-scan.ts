import { TUNING_PLUG_CATEGORY } from "../armory/stats";
import type { ItemDef } from "./item-def";
import type { Manifest } from "./load";
import { memoByManifest } from "./memo";

export type PlugEntry = readonly [hash: number, def: ItemDef];

export interface ManifestPlugIndex {
  /** Every plug grouped by its exact `plugCategoryIdentifier`, in item-table order. */
  readonly byCategory: ReadonlyMap<string, readonly PlugEntry[]>;
  /** Every plug whose category contains TUNING_PLUG_CATEGORY (substring match, as plugKindForCategory), in item-table order. */
  readonly tuningPlugs: readonly PlugEntry[];
}

/**
 * One pass over `DestinyInventoryItemDefinition` per manifest, grouping plugs by category,
 * so the startup scans (stat mods, tuning plugs, artifice mods, fragments, archetypes,
 * legacy raid plugs) each read their own category instead of walking the whole table.
 * Every category is indexed, so a caller never depends on a list kept in sync here.
 */
export const getManifestPlugIndex = memoByManifest((manifest: Manifest): ManifestPlugIndex => {
  const byCategory = new Map<string, PlugEntry[]>();
  const tuningPlugs: PlugEntry[] = [];
  const table = manifest.all("DestinyInventoryItemDefinition");
  for (const key in table) {
    const def = table[key];
    const cat = def.plug?.plugCategoryIdentifier;
    if (!cat) continue;
    const entry: PlugEntry = [Number(key), def];
    let bucket = byCategory.get(cat);
    if (!bucket) {
      bucket = [];
      byCategory.set(cat, bucket);
    }
    bucket.push(entry);
    if (cat.includes(TUNING_PLUG_CATEGORY)) tuningPlugs.push(entry);
  }
  return { byCategory, tuningPlugs };
});
