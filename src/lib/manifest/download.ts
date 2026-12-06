import type {
  DestinyInventoryItemDefinition,
  DestinyMaterialRequirementSetDefinition,
  DestinyPlugSetDefinition,
  DestinySandboxPerkDefinition,
  DestinySocketTypeDefinition,
} from "bungie-api-ts/destiny2";
import { isFestivalMask } from "@/lib/armory/festival-masks";
import { ARTIFACT_BUCKET } from "@/lib/armory/artifact-items";
import { POSTMASTER_BUCKET } from "@/lib/bungie/constants";
import { ITEM_TYPE_ARMOR, ITEM_TYPE_SUBCLASS } from "@/lib/bungie/item-state";
import { setCachedTable } from "./db";
import { projectItemDef, projectItemDefLean, type ItemDef } from "./item-def";
import {
  MANIFEST_TABLES,
  type ManifestTableName,
  type ManifestTables,
  type PlugSetDef,
  type SandboxPerkDef,
  type SocketTypeDef,
} from "./tables";

/**
 * Downloading the manifest tables: fetch, filter + project the (200 MB) item table, and
 * write each table to IndexedDB. Runs in a Web Worker on first visit (see
 * download-worker.ts) and inline where workers are unavailable — this module must stay
 * free of DOM and React imports.
 */

const BUNGIE_ROOT = "https://www.bungie.net";

// DestinyItemType values the (huge) item table is filtered on.
const ITEM_TYPE_NONE = 0;
const ITEM_TYPE_MOD = 19;
const ITEM_TYPE_CURRENCY = 1;
const ITEM_TYPE_DUMMY = 20;

/** `jsonWorldComponentContentPaths.en` from the manifest info: table name → path. */
export type TablePaths = Record<ManifestTableName, string>;

export type DownloadProgress = (message: string, progress: number) => void;

/** Worker protocol. */
export type DownloadRequest = { stamp: string; paths: TablePaths };
export type DownloadResponse =
  | { kind: "progress"; message: string; progress: number }
  | { kind: "done"; tables: ManifestTables }
  | { kind: "error"; message: string };

/**
 * Every item any material requirement set charges (Glimmer, Enhancement Cores, …).
 * Materials are itemType None/Currency, so they need keeping by hash to survive the
 * item-table filter and give masterwork costs their names and icons.
 */
export function materialItemHashes(
  sets: Record<number, DestinyMaterialRequirementSetDefinition>,
): Set<number> {
  const out = new Set<number>();
  for (const key in sets) {
    for (const m of sets[key].materials ?? []) out.add(m.itemHash);
  }
  return out;
}

/**
 * Item buckets the inventory manager draws (weapons, ghosts, vehicles, ships, emblems,
 * consumables, mods, engrams, quests). Their items are kept with the lean projection
 * unless the filter below already keeps them in full.
 */
const MANAGER_BUCKETS = new Set([
  1498876634, // Kinetic Weapons
  2465295065, // Energy Weapons
  953998645, // Power Weapons
  4023194814, // Ghost
  2025709351, // Vehicle
  284967655, // Ships
  4274335291, // Emblems
  1469714392, // Consumables
  3313201758, // Modifications
  375726501, // Engrams
  1345459588, // Quests
]);

/**
 * A bucket with no bucket definition. Its itemType None items are ~3,500 gear previews
 * (vendor and Portal rewards that can't be held) and ~5,000 real engrams (tiered
 * Distorted Engrams, Focused Umbral Engrams, …), told apart by whether they recover to
 * the postmaster.
 */
const UNDEFINED_BUCKET = 2422292810;

function isGearPreview(def: DestinyInventoryItemDefinition): boolean {
  return (
    def.itemType === ITEM_TYPE_NONE &&
    def.inventory?.bucketTypeHash === UNDEFINED_BUCKET &&
    def.inventory.recoveryBucketTypeHash !== POSTMASTER_BUCKET
  );
}

/**
 * Anything else a player can hold, so the manager can name it in the postmaster, which
 * takes items from any bucket (packages, seasonal materials, keycards, quest steps, …).
 */
function isHoldable(def: DestinyInventoryItemDefinition): boolean {
  return (
    !!def.inventory &&
    !!def.displayProperties?.name &&
    def.itemType !== ITEM_TYPE_DUMMY &&
    !isGearPreview(def)
  );
}

/**
 * Keep armor, subclasses, artifacts, plugs/mods, Festival of the Lost masks, and upgrade materials,
 * projected down to the fields the app reads (`ItemDef`), plus a lean copy of anything
 * else the inventory manager can show.
 */
export function filterInventoryItems(
  all: Record<number, DestinyInventoryItemDefinition>,
  materials: Set<number>,
): Record<number, ItemDef> {
  const out: Record<number, ItemDef> = {};
  for (const key in all) {
    const def = all[key];
    // FotL masks use the helmet bucket but are not itemType Armor — without this
    // they vanish from the cached item table and never enter the armory.
    if (
      def.itemType === ITEM_TYPE_ARMOR ||
      materials.has(Number(key)) ||
      def.itemType === ITEM_TYPE_MOD ||
      def.itemType === ITEM_TYPE_SUBCLASS ||
      // Artifacts keep their sockets: the loadout picker reads each perk socket's pool.
      def.inventory?.bucketTypeHash === ARTIFACT_BUCKET ||
      def.plug ||
      isFestivalMask(Number(key), def)
    ) {
      out[key as unknown as number] = projectItemDef(def);
    } else if (
      !def.redacted &&
      (MANAGER_BUCKETS.has(def.inventory?.bucketTypeHash as number) ||
        // The vault header lists the profile currencies (Bright Dust, …).
        def.itemType === ITEM_TYPE_CURRENCY ||
        isHoldable(def))
    ) {
      out[key as unknown as number] = projectItemDefLean(def);
    }
  }
  return out;
}

/** Project DestinyPlugSetDefinition down to the plug hashes the app reads (~10 MB → ~1.8 MB). */
export function projectPlugSets(
  all: Record<number, DestinyPlugSetDefinition>,
): Record<number, PlugSetDef> {
  const out: Record<number, PlugSetDef> = {};
  for (const key in all) {
    const def = all[key];
    out[Number(key)] = {
      hash: def.hash,
      reusablePlugItems: (def.reusablePlugItems ?? []).map((p) => ({
        plugItemHash: p.plugItemHash,
      })),
    };
  }
  return out;
}

/** Project DestinySandboxPerkDefinition down to name/description/icon/isDisplayable (~2.4 MB → ~1.2 MB). */
export function projectSandboxPerks(
  all: Record<number, DestinySandboxPerkDefinition>,
): Record<number, SandboxPerkDef> {
  const out: Record<number, SandboxPerkDef> = {};
  for (const key in all) {
    const def = all[key];
    const dp = def.displayProperties;
    out[Number(key)] = {
      hash: def.hash,
      displayProperties: {
        name: dp?.name ?? "",
        description: dp?.description ?? "",
        ...(dp?.icon ? { icon: dp.icon } : {}),
      },
      isDisplayable: def.isDisplayable,
    };
  }
  return out;
}

/** Project DestinySocketTypeDefinition down to socketCategoryHash + plugWhitelist categories (~1.3 MB → ~0.4 MB). */
export function projectSocketTypes(
  all: Record<number, DestinySocketTypeDefinition>,
): Record<number, SocketTypeDef> {
  const out: Record<number, SocketTypeDef> = {};
  for (const key in all) {
    const def = all[key];
    out[Number(key)] = {
      hash: def.hash,
      socketCategoryHash: def.socketCategoryHash,
      plugWhitelist: (def.plugWhitelist ?? []).map((w) => ({
        categoryIdentifier: w.categoryIdentifier,
      })),
    };
  }
  return out;
}

/**
 * Tables trimmed at download to the fields the app reads (each has a narrow type in
 * tables.ts). Tables not listed are stored as Bungie sends them; the item table has its
 * own filter (filterInventoryItems), which needs the material sets.
 */
const PROJECTIONS: Partial<Record<ManifestTableName, (all: Record<number, never>) => Record<number, unknown>>> = {
  DestinyPlugSetDefinition: projectPlugSets,
  DestinySandboxPerkDefinition: projectSandboxPerks,
  DestinySocketTypeDefinition: projectSocketTypes,
};

async function downloadTable(path: string): Promise<Record<number, unknown>> {
  const res = await fetch(`${BUNGIE_ROOT}${path}`);
  if (!res.ok) throw new Error(`Failed to download ${path}: ${res.status}`);
  return res.json();
}

/**
 * Download every table concurrently and cache each as it lands under `stamp`. Nothing
 * already cached is touched: the caller commits the stamp (db.ts `commitVersion`) only
 * after every table is in, so a download that fails partway leaves the previous cache
 * intact and the next load serves it (and retries the download in the background).
 */
export async function downloadTables(
  stamp: string,
  paths: TablePaths,
  onProgress?: DownloadProgress,
): Promise<ManifestTables> {
  const tables = {} as ManifestTables;
  let done = 0;
  onProgress?.(`Downloading game data (0/${MANIFEST_TABLES.length})…`, 0);
  // The item filter needs the (tiny) material table to know which currencies to keep.
  const materialSets = downloadTable(
    paths.DestinyMaterialRequirementSetDefinition,
  ) as Promise<Record<number, DestinyMaterialRequirementSetDefinition>>;
  await Promise.all(
    MANIFEST_TABLES.map(async (table) => {
      const raw =
        table === "DestinyMaterialRequirementSetDefinition"
          ? await materialSets
          : await downloadTable(paths[table]);
      const project = PROJECTIONS[table];
      const data =
        table === "DestinyInventoryItemDefinition"
          ? filterInventoryItems(
              raw as Record<number, DestinyInventoryItemDefinition>,
              materialItemHashes(await materialSets),
            )
          : project
            ? project(raw as Record<number, never>)
            : raw;
      tables[table] = data as never;
      await setCachedTable(stamp, table, data as Record<number, unknown>);
      done++;
      onProgress?.(
        `Downloading game data (${done}/${MANIFEST_TABLES.length})…`,
        done / MANIFEST_TABLES.length,
      );
    }),
  );
  return tables;
}
