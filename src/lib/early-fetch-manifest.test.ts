// The IDB classes idb relies on (IDBRequest, …) as globals; each test then swaps in an empty factory.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MANIFEST_CACHE_REVISION, MANIFEST_TABLES, type ManifestTableName } from "./manifest/tables";

/**
 * The inline bootstrap reads the manifest cache without importing db.ts. These tests write
 * through the real db.ts (fake-indexeddb) and read back through the real script, so a
 * change to the cache layout that the script doesn't follow fails here instead of quietly
 * turning the warm start off.
 */

const STAMP = `245114.1:${MANIFEST_CACHE_REVISION}`;

/** A small table per manifest table; the item table gets enough rows for every shard. */
function sampleTables(): Record<ManifestTableName, Record<number, { hash: number; name: string }>> {
  const out = {} as Record<ManifestTableName, Record<number, { hash: number; name: string }>>;
  MANIFEST_TABLES.forEach((table, t) => {
    const rows = table === "DestinyInventoryItemDefinition" ? 40 : 3;
    out[table] = {};
    for (let i = 0; i < rows; i++) {
      const hash = 1000 * (t + 1) + i;
      out[table][hash] = { hash, name: `${table} ${i}` };
    }
  });
  return out;
}

/** Fresh IndexedDB, and fresh modules so db.ts doesn't hold a connection to the old one. */
async function freshModules() {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.resetModules();
  const db = await import("./manifest/db");
  const early = await import("./early-fetch");
  return { db, early };
}

/** Run the inline script as the browser would, with the session answering `authenticated`. */
function runScript(script: string, authenticated: boolean) {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/auth/session"
        ? new Response(JSON.stringify({ authenticated }))
        : new Response("{}"),
    ),
  );
  new Function(script)();
}

describe("EARLY_FETCH_SCRIPT reads the manifest cache db.ts writes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("signed in: every table comes back, the sharded item table merged", async () => {
    const { db, early } = await freshModules();
    const tables = sampleTables();
    for (const table of MANIFEST_TABLES) await db.setCachedTable(STAMP, table, tables[table]);
    await db.commitVersion(STAMP);

    runScript(early.EARLY_FETCH_SCRIPT, true);
    const got = await early.takeEarlyManifest();
    expect(got?.stamp).toBe(STAMP);
    for (const table of MANIFEST_TABLES) expect(got?.tables[table]).toEqual(tables[table]);
    // And db.ts reads the same thing back.
    expect(await db.getCachedTable(STAMP, "DestinyInventoryItemDefinition")).toEqual(
      tables.DestinyInventoryItemDefinition,
    );
  });

  test("signed out: no read", async () => {
    const { db, early } = await freshModules();
    const tables = sampleTables();
    for (const table of MANIFEST_TABLES) await db.setCachedTable(STAMP, table, tables[table]);
    await db.commitVersion(STAMP);

    runScript(early.EARLY_FETCH_SCRIPT, false);
    expect(await early.takeEarlyManifest()).toBeUndefined();
  });

  test("a cache from another filter revision is ignored", async () => {
    const { db, early } = await freshModules();
    const stale = "245114.1:item-def-projection-v8";
    const tables = sampleTables();
    for (const table of MANIFEST_TABLES) await db.setCachedTable(stale, table, tables[table]);
    await db.commitVersion(stale);

    runScript(early.EARLY_FETCH_SCRIPT, true);
    expect(await early.takeEarlyManifest()).toBeUndefined();
  });

  test("a missing shard means no early manifest", async () => {
    const { db, early } = await freshModules();
    const tables = sampleTables();
    for (const table of MANIFEST_TABLES) {
      if (table !== "DestinyInventoryItemDefinition") await db.setCachedTable(STAMP, table, tables[table]);
    }
    await db.commitVersion(STAMP);

    runScript(early.EARLY_FETCH_SCRIPT, true);
    expect(await early.takeEarlyManifest()).toBeUndefined();
  });

  test("a first visit (no database) neither reads nor creates one", async () => {
    const { early } = await freshModules();
    runScript(early.EARLY_FETCH_SCRIPT, true);
    expect(await early.takeEarlyManifest()).toBeUndefined();
    expect(await indexedDB.databases()).toEqual([]);
  });
});
