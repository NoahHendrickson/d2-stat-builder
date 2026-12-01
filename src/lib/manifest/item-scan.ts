import type { ItemDef } from "./item-def";
import type { Manifest } from "./load";
import { memoByManifest } from "./memo";

export type PlugEntry = readonly [hash: number, def: ItemDef];

export interface ManifestPlugIndex {
  /** Relevant plugs grouped by exact `plugCategoryIdentifier`. */
  readonly byCategory: ReadonlyMap<string, readonly PlugEntry[]>;
  /** Every plug whose category contains `"tuning"` (substring match). */
  readonly tuningPlugs: readonly PlugEntry[];
}

/**
 * The exact plug categories our startup/builder scans query (~300 items out of ~11,000
 * plugs in the item table). Filtering to only these avoids allocating 11,000 tuples and
 * 300+ unused category arrays for ornaments, shaders, and weapon perks during startup.
 */
const INDEXED_CATEGORIES = new Set<string>([
  "enhancements.v2_general",
  "enhancements.artifice",
  "armor_archetypes",
  // Subclass fragments (fragments.ts CATEGORY_SUBCLASS)
  "shared.arc.fragments",
  "shared.solar.fragments",
  "shared.void.fragments",
  "shared.stasis.trinkets",
  "shared.strand.fragments",
  "shared.prism.fragments",
  // Legacy raid mod sockets (legacy-raids.ts LEGACY_RAIDS)
  "enhancements.season_outlaw",
  "enhancements.raid_garden",
  "enhancements.raid_descent",
  "enhancements.raid_v520",
  "enhancements.raid_v600",
  "enhancements.raid_v620",
  "enhancements.raid_v700",
  "enhancements.raid_v720",
  "enhancements.raid_v800",
]);

/**
 * One pass over `DestinyInventoryItemDefinition` per manifest session to index the small
 * set of plug categories the app scans (stat mods, tuning plugs, artifice mods, fragments,
 * archetypes, legacy raid plugs).
 */
export const getManifestPlugIndex = memoByManifest((manifest: Manifest): ManifestPlugIndex => {
  const byCategory = new Map<string, PlugEntry[]>();
  const tuningPlugs: PlugEntry[] = [];
  const table = manifest.all("DestinyInventoryItemDefinition");
  for (const key in table) {
    const def = table[key];
    const cat = def.plug?.plugCategoryIdentifier;
    if (!cat) continue;
    const isIndexed = INDEXED_CATEGORIES.has(cat);
    const isTuning = cat.includes("tuning");
    if (!isIndexed && !isTuning) continue;
    const entry: PlugEntry = [Number(key), def];
    if (isIndexed) {
      let bucket = byCategory.get(cat);
      if (!bucket) {
        bucket = [];
        byCategory.set(cat, bucket);
      }
      bucket.push(entry);
    }
    if (isTuning) tuningPlugs.push(entry);
  }
  return { byCategory, tuningPlugs };
});
