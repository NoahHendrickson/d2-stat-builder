/**
 * Where the manifest cache lives in IndexedDB: the database, its stores, and the record
 * keys each table is stored under. db.ts reads and writes through it, and the inline
 * bootstrap (early-fetch.ts), which can't import at runtime, interpolates these values,
 * so the two can't drift apart.
 *
 * Tables are stored under `<stamp>/<table>` keys in the tables store, and the live stamp
 * (Bungie version + our filter revision) in the meta store.
 */
import { MANIFEST_TABLES, type ManifestTableName } from "./tables";

export const CACHE_DB = {
  name: "stat-builder-manifest",
  version: 1,
  tablesStore: "tables",
  metaStore: "meta",
  /** The meta store key holding the live stamp. */
  versionKey: "version",
} as const;

/**
 * Tables split across several records, round-robin by key. The ~17 MB item table in 8:
 * each structured-clone read stays short (no single ~85 ms main-thread task), and the
 * browser's reads pipeline with the main thread's deserialisation on a warm start.
 */
const SHARDS: Partial<Record<ManifestTableName, number>> = {
  DestinyInventoryItemDefinition: 8,
};

/** Every record key a table is stored under for `stamp`: one, or one per shard. */
export function keysFor(stamp: string, table: ManifestTableName): string[] {
  const base = `${stampPrefix(stamp)}${table}`;
  const shards = SHARDS[table];
  return shards ? Array.from({ length: shards }, (_, i) => `${base}#${i}`) : [base];
}

/** What every key stored under `stamp` starts with. */
export const stampPrefix = (stamp: string): string => `${stamp}/`;

/**
 * Every table with the key suffixes its records use: a record's key is the stamp plus the
 * suffix. For the inline bootstrap, which only knows the stamp at runtime.
 */
export const TABLE_KEY_SUFFIXES: [ManifestTableName, string[]][] = MANIFEST_TABLES.map(
  (table) => [table, keysFor("", table)],
);
