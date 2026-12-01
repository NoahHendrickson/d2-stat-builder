import { openDB, type IDBPDatabase } from "idb";
import { ITEM_TABLE_SHARDS, type ManifestTableName } from "./tables";

/**
 * IndexedDB cache for the Destiny manifest. Tables are stored under `<stamp>/<table>`
 * keys in the `tables` store and the live stamp (Bungie version + our filter revision)
 * in the `meta` store. A download writes its tables under the NEW stamp while the old
 * ones stay readable, and `commitVersion` then flips the stamp and drops every table
 * that isn't under it — so a download that dies partway (tab closed, worker killed)
 * leaves the previous cache intact and served.
 */

const DB_NAME = "stat-builder-manifest";
const DB_VERSION = 1;
const TABLES_STORE = "tables";
const META_STORE = "meta";
const VERSION_KEY = "version";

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

const ITEM_TABLE: ManifestTableName = "DestinyInventoryItemDefinition";
const tableKey = (stamp: string, table: ManifestTableName) => `${stamp}/${table}`;
const itemShardKey = (stamp: string, index: number) => `${stamp}/${ITEM_TABLE}#${index}`;

export async function getCachedVersion(): Promise<string | undefined> {
  return (await getDb()).get(META_STORE, VERSION_KEY);
}

export async function getCachedTable<T>(
  stamp: string,
  table: ManifestTableName,
): Promise<Record<number, T> | undefined> {
  const db = await getDb();
  if (table !== ITEM_TABLE) {
    return db.get(TABLES_STORE, tableKey(stamp, table));
  }
  const tx = db.transaction(TABLES_STORE, "readonly");
  const store = tx.objectStore(TABLES_STORE);
  const shards = await Promise.all(
    Array.from({ length: ITEM_TABLE_SHARDS }, (_, i) => store.get(itemShardKey(stamp, i))),
  );
  if (!shards.every((s) => s)) return undefined;
  const out = {} as Record<number, T>;
  for (const shard of shards) Object.assign(out, shard);
  return out;
}

export async function setCachedTable<T>(
  stamp: string,
  table: ManifestTableName,
  data: Record<number, T>,
): Promise<void> {
  const db = await getDb();
  if (table !== ITEM_TABLE) {
    await db.put(TABLES_STORE, data, tableKey(stamp, table));
    return;
  }
  const shards = Array.from(
    { length: ITEM_TABLE_SHARDS },
    () => ({}) as Record<string, unknown>,
  );
  let i = 0;
  for (const key in data) {
    shards[i++ % ITEM_TABLE_SHARDS][key] = (data as Record<string, unknown>)[key];
  }
  const tx = db.transaction(TABLES_STORE, "readwrite");
  const store = tx.objectStore(TABLES_STORE);
  await Promise.all([
    ...shards.map((shard, idx) => store.put(shard, itemShardKey(stamp, idx))),
    tx.done,
  ]);
}

/**
 * Make `stamp` the live cache: write the version and delete every table stored under
 * any other stamp (a previous version, or an abandoned download), in one transaction.
 */
export async function commitVersion(stamp: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction([TABLES_STORE, META_STORE], "readwrite");
  const tables = tx.objectStore(TABLES_STORE);
  const prefix = `${stamp}/`;
  for (const key of await tables.getAllKeys()) {
    if (typeof key !== "string" || !key.startsWith(prefix)) await tables.delete(key);
  }
  await tx.objectStore(META_STORE).put(stamp, VERSION_KEY);
  await tx.done;
}
