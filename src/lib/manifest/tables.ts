import type {
  DestinyStatDefinition,
  DestinyStatGroupDefinition,
  DestinyEquipableItemSetDefinition,
  DestinyClassDefinition,
  DestinyDamageTypeDefinition,
  DestinySeasonDefinition,
  DestinyMaterialRequirementSetDefinition,
  DestinyInventoryBucketDefinition,
  DestinyBreakerTypeDefinition,
} from "bungie-api-ts/destiny2";
import type { ItemDef } from "./item-def";

/**
 * Bump when any manifest table filter or projection changes so IndexedDB isn't stuck
 * with stale shapes. Shared with early-fetch.ts so the inline bootstrap validates the
 * same stamp before reading cached tables.
 */
export const MANIFEST_CACHE_REVISION = "item-def-projection-v10";

/**
 * Number of IndexedDB shards for `DestinyInventoryItemDefinition`. Splitting the
 * ~17 MB table into smaller records keeps each IDB structured-clone deserialization
 * brief (avoiding an ~85 ms main-thread long task) and pipelines browser IO with
 * main-thread deserialization on warm startup.
 */
export const ITEM_TABLE_SHARDS = 8;

/** The manifest definition tables this app needs for armor optimization. */
export const MANIFEST_TABLES = [
  "DestinyInventoryItemDefinition",
  "DestinyStatDefinition",
  "DestinyStatGroupDefinition",
  "DestinyEquipableItemSetDefinition",
  "DestinySandboxPerkDefinition",
  "DestinyPlugSetDefinition",
  "DestinySocketTypeDefinition",
  "DestinyClassDefinition",
  "DestinyDamageTypeDefinition",
  // Tiny; maps the profile's currentSeasonHash → seasonNumber for saved artifact perks.
  "DestinySeasonDefinition",
  // Tiny; what each armor masterwork level costs (glimmer, cores, prisms, shards).
  "DestinyMaterialRequirementSetDefinition",
  // Tiny; inventory slot names and capacities (vault, postmaster, …) for the manager.
  "DestinyInventoryBucketDefinition",
  // Tiny (3 rows); champion icons for the manager tiles.
  "DestinyBreakerTypeDefinition",
] as const;

export type ManifestTableName = (typeof MANIFEST_TABLES)[number];

/**
 * The fields kept from DestinyPlugSetDefinition at download (download.ts projectPlugSets):
 * the plugs, in Bungie's order. Typed narrowly so reading a dropped field fails to compile.
 */
export interface PlugSetDef {
  hash: number;
  reusablePlugItems: { plugItemHash: number }[];
}

/** The fields kept from DestinySandboxPerkDefinition (download.ts projectSandboxPerks). */
export interface SandboxPerkDef {
  hash: number;
  displayProperties: { name: string; description: string; icon?: string };
  isDisplayable: boolean;
}

/** The fields kept from DestinySocketTypeDefinition (download.ts projectSocketTypes). */
export interface SocketTypeDef {
  hash: number;
  socketCategoryHash: number;
  plugWhitelist: { categoryIdentifier: string }[];
}

/** A manifest table is a map of definition hash -> definition. */
export type DefinitionTable<T> = Record<number, T>;

export interface ManifestTables {
  /** Projected to the fields the app reads — see item-def.ts. */
  DestinyInventoryItemDefinition: DefinitionTable<ItemDef>;
  DestinyStatDefinition: DefinitionTable<DestinyStatDefinition>;
  DestinyStatGroupDefinition: DefinitionTable<DestinyStatGroupDefinition>;
  DestinyEquipableItemSetDefinition: DefinitionTable<DestinyEquipableItemSetDefinition>;
  /** Projected at download — see SandboxPerkDef. */
  DestinySandboxPerkDefinition: DefinitionTable<SandboxPerkDef>;
  /** Projected at download — see PlugSetDef. */
  DestinyPlugSetDefinition: DefinitionTable<PlugSetDef>;
  /** Projected at download — see SocketTypeDef. */
  DestinySocketTypeDefinition: DefinitionTable<SocketTypeDef>;
  DestinyClassDefinition: DefinitionTable<DestinyClassDefinition>;
  DestinyDamageTypeDefinition: DefinitionTable<DestinyDamageTypeDefinition>;
  DestinySeasonDefinition: DefinitionTable<DestinySeasonDefinition>;
  DestinyMaterialRequirementSetDefinition: DefinitionTable<DestinyMaterialRequirementSetDefinition>;
  DestinyInventoryBucketDefinition: DefinitionTable<DestinyInventoryBucketDefinition>;
  DestinyBreakerTypeDefinition: DefinitionTable<DestinyBreakerTypeDefinition>;
}
