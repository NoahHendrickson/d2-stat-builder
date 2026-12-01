import { memoByManifest } from "../manifest/memo";
import { getManifestPlugIndex } from "../manifest/item-scan";
import type { Manifest } from "../manifest/load";
import {
  ARMOR_ARCHETYPE_PLUG_CATEGORY,
  STAT_HASHES,
  STAT_LABELS,
  STAT_ORDER,
} from "./stats";

/** An Armor 3.0 archetype: its fixed primary (30) and secondary (25) stat indices. */
export interface ArmorArchetype {
  name: string;
  primary: number;
  secondary: number;
}

const STAT_BY_LABEL = new Map(
  STAT_ORDER.map((key, i) => [STAT_LABELS[key].toLowerCase(), i]),
);

/**
 * Read an archetype plug's "Primary Stat: X / Secondary Stat: Y" description lines
 * into stat indices, or null when either is missing or unrecognized.
 */
export function parseArchetypeDescription(
  description: string,
): { primary: number; secondary: number } | null {
  const stat = (label: string) => {
    const m = description.match(new RegExp(`${label} Stat:\\s*([A-Za-z]+)`, "i"));
    return m ? STAT_BY_LABEL.get(m[1].toLowerCase()) : undefined;
  };
  const primary = stat("Primary");
  const secondary = stat("Secondary");
  if (primary === undefined || secondary === undefined || primary === secondary) return null;
  return { primary, secondary };
}

/**
 * Every Armor 3.0 archetype (Gunner, Brawler, …) with its primary and secondary stat,
 * scanned from the archetype plugs so a new archetype needs no code change. Sorted by
 * name; one entry per name (redacted and duplicate plugs skipped).
 */
export const getArchetypes = memoByManifest((manifest): ArmorArchetype[] => {
  const byName = new Map<string, ArmorArchetype>();
  const entries = getManifestPlugIndex(manifest).byCategory.get(ARMOR_ARCHETYPE_PLUG_CATEGORY);
  if (!entries) return [];
  for (const [, def] of entries) {
    const name = def.displayProperties?.name;
    if (def.redacted || !name || byName.has(name)) continue;
    const stats = parseArchetypeDescription(def.displayProperties.description ?? "");
    if (stats) byName.set(name, { name, ...stats });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
});

/**
 * An archetype's glyph by name: its primary stat's icon, the archetype plug's art
 * without the shield frame (as the Manager's item tiles show it).
 */
export function archetypeStatIcon(manifest: Manifest, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const primary = getArchetypes(manifest).find((a) => a.name === name)?.primary;
  if (primary === undefined) return undefined;
  return (
    manifest.def("DestinyStatDefinition", STAT_HASHES[STAT_ORDER[primary]])?.displayProperties
      ?.icon || undefined
  );
}
