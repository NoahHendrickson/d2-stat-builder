import { openDB, type IDBPDatabase } from "idb";
import { CACHE_DB, keysFor, stampPrefix } from "./cache-layout";
import type { ManifestTableName } from "./tables";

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

export async function getCachedTable<T>(
  stamp: string,
  table: ManifestTableName,
): Promise<Record<number, T> | undefined> {
  const keys = keysFor(stamp, table);
  const tx = (await getDb()).transaction(TABLES_STORE, "readonly");
  const records = await Promise.all(keys.map((key) => tx.store.get(key)));
  if (!records.every((r) => r)) return undefined;
  if (records.length === 1) return records[0];
  return Object.assign({}, ...records);
}

/** Read every table in one readonly transaction (fallback path when early-fetch missed). */
export async function getCachedTables(
  stamp: string,
  tables: readonly ManifestTableName[],
): Promise<Record<string, Record<number, unknown>> | undefined> {
  const tx = (await getDb()).transaction(TABLES_STORE, "readonly");
  const groups = await Promise.all(
    tables.map((table) => Promise.all(keysFor(stamp, table).map((key) => tx.store.get(key)))),
  );
  const out: Record<string, Record<number, unknown>> = {};
  for (let i = 0; i < tables.length; i++) {
    const records = groups[i];
    if (!records.every((r) => r)) return undefined;
    out[tables[i]] = records.length === 1 ? records[0] : Object.assign({}, ...records);
  }
  return out;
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
