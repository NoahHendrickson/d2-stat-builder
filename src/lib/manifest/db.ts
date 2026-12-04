import { openDB, type IDBPDatabase } from "idb";
import { CACHE_DB, keysFor, stampPrefix } from "./cache-layout";
import { MANIFEST_TABLES, type ManifestTableName, type ManifestTables } from "./tables";

/**
 * IndexedDB cache for the Destiny manifest, laid out as cache-layout.ts says. A download
 * writes its tables under the NEW stamp while the old ones stay readable, and
 * `commitVersion` then flips the stamp and drops every table that isn't under it — so a
 * download that dies partway (tab closed, worker killed) leaves the previous cache intact
 * and served.
 */

const { name: DB_NAME, version: DB_VERSION, tablesStore: TABLES_STORE, metaStore: META_STORE, versionKey: VERSION_KEY } =
  CACHE_DB;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        db.createObjectStore(TABLES_STORE);
        db.createObjectStore(META_STORE);
      },
    });
  }
  return dbPromise;
}

export async function getCachedVersion(): Promise<string | undefined> {
  return (await getDb()).get(META_STORE, VERSION_KEY);
}

/** One table's shards under `stamp`, merged; undefined when any shard is missing. */
async function readTable<T>(
  store: { get(key: string): Promise<unknown> },
  stamp: string,
  table: ManifestTableName,
): Promise<Record<number, T> | undefined> {
  const records = (await Promise.all(keysFor(stamp, table).map((key) => store.get(key)))) as
    (Record<number, T> | undefined)[];
  if (!records.every((r) => r)) return undefined;
  return records.length === 1 ? records[0] : Object.assign({}, ...records);
}

export async function getCachedTable<T>(
  stamp: string,
  table: ManifestTableName,
): Promise<Record<number, T> | undefined> {
  return readTable<T>((await getDb()).transaction(TABLES_STORE, "readonly").store, stamp, table);
}

/**
 * Every manifest table under `stamp`, read in one readonly transaction (the fallback when
 * the early fetch missed); undefined when any of them is incomplete.
 */
export async function getCachedTables(stamp: string): Promise<ManifestTables | undefined> {
  const { store } = (await getDb()).transaction(TABLES_STORE, "readonly");
  const read = await Promise.all(MANIFEST_TABLES.map((table) => readTable(store, stamp, table)));
  if (!read.every((t) => t)) return undefined;
  return Object.fromEntries(MANIFEST_TABLES.map((table, i) => [table, read[i]])) as unknown as ManifestTables;
}

export async function setCachedTable<T>(
  stamp: string,
  table: ManifestTableName,
  data: Record<number, T>,
): Promise<void> {
  const keys = keysFor(stamp, table);
  // One record per key: the whole table, or its definitions dealt round-robin.
  let records: Record<number, T>[] = [data];
  if (keys.length > 1) {
    records = keys.map(() => ({}));
    let i = 0;
    for (const hash in data) records[i++ % keys.length][hash] = data[hash];
  }
  const tx = (await getDb()).transaction(TABLES_STORE, "readwrite");
  await Promise.all([...records.map((record, i) => tx.store.put(record, keys[i])), tx.done]);
}

/**
 * Make `stamp` the live cache: write the version and delete every table stored under
 * any other stamp (a previous version, or an abandoned download), in one transaction.
 */
export async function commitVersion(stamp: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction([TABLES_STORE, META_STORE], "readwrite");
  const tables = tx.objectStore(TABLES_STORE);
  const prefix = stampPrefix(stamp);
  const keys = await tables.getAllKeys();
  const deletes: Promise<void>[] = [];
  for (const key of keys) {
    if (typeof key !== "string" || !key.startsWith(prefix)) deletes.push(tables.delete(key));
  }
  await Promise.all([...deletes, tx.objectStore(META_STORE).put(stamp, VERSION_KEY), tx.done]);
}
