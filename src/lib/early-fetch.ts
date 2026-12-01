import { CACHE_DB, TABLE_KEY_SUFFIXES } from "@/lib/manifest/cache-layout";
import { MANIFEST_CACHE_REVISION, type ManifestTables } from "@/lib/manifest/tables";

/**
 * The startup reads that gate everything else — the session check, the profile fetch,
 * and (on a warm load, once the session says signed in) the cached manifest from
 * IndexedDB — are started by an inline script in the root layout, before the app bundle
 * has downloaded, parsed, and hydrated.
 * The query functions take the in-flight results from `window.__d2Early` (once) instead
 * of starting their own.
 *
 * It is an inline script, so it relies on `script-src 'unsafe-inline'` in the CSP
 * (next.config.ts). If that is ever tightened to a nonce, this must become a nonced
 * script or the requests silently start late (the app keeps working, just slower).
 */

export interface EarlyManifest {
  stamp: string;
  tables: ManifestTables;
}

interface EarlyFetches {
  session?: Promise<Response>;
  /** Resolves to null when the session came back unauthenticated. */
  profile?: Promise<Response | null>;
  /** Cached manifest from IndexedDB, or null if signed out / cold / stale revision. */
  manifest?: Promise<EarlyManifest | null>;
}

declare global {
  interface Window {
    __d2Early?: EarlyFetches;
  }
}

const J = JSON.stringify;

/**
 * Reads the cached manifest the way db.ts lays it out (cache-layout.ts), resolving
 * `{ stamp, tables }` or null (no cache, another revision, a missing record, any error).
 * Never creates the database: a first visit aborts the upgrade.
 */
const READ_MANIFEST = [
  "function(){return new Promise(function(done){",
  "try{var o=indexedDB.open(" + J(CACHE_DB.name) + "," + CACHE_DB.version + ");",
  "o.onupgradeneeded=function(){try{o.transaction.abort()}catch(x){}done(null)};",
  "o.onerror=function(){done(null)};",
  "o.onsuccess=function(){var db=o.result;",
  "try{var tx=db.transaction([" + J(CACHE_DB.metaStore) + "," + J(CACHE_DB.tablesStore) + "],\"readonly\");",
  "var vr=tx.objectStore(" + J(CACHE_DB.metaStore) + ").get(" + J(CACHE_DB.versionKey) + ");",
  "vr.onerror=function(){db.close();done(null)};",
  "vr.onsuccess=function(){",
  // The stamp must be from this filter revision (load.ts versionOf).
  "var st=vr.result,sfx=" + J(`:${MANIFEST_CACHE_REVISION}`) + ";",
  "if(typeof st!==\"string\"||st.length<=sfx.length||st.slice(-sfx.length)!==sfx){db.close();done(null);return}",
  "var tables=" + J(TABLE_KEY_SUFFIXES) + ",store=tx.objectStore(" + J(CACHE_DB.tablesStore) + "),out={},left=0,ok=true;",
  "var fin=function(){if(--left===0){db.close();done(ok?{stamp:st,tables:out}:null)}};",
  "tables.forEach(function(t){var merged=out[t[0]]={};t[1].forEach(function(k){left++;",
  "var r=store.get(st+k);",
  "r.onerror=function(){ok=false;fin()};",
  "r.onsuccess=function(){if(!r.result)ok=false;else if(t[1].length===1)out[t[0]]=r.result;else Object.assign(merged,r.result);fin()};",
  "})});",
  "};",
  "}catch(x){db.close();done(null)}};",
  "}catch(x){done(null)}",
  "})}",
].join("");

/** Inline bootstrap script (ES5, no dependencies). Keep in sync with the query functions. */
export const EARLY_FETCH_SCRIPT = [
  "(function(){",
  "var e=window.__d2Early={};",
  'e.session=fetch("/api/auth/session",{cache:"no-store"});',
  "var a=e.session.then(function(r){return r.ok?r.clone().json():null});",
  'e.profile=a.then(function(s){return s&&s.authenticated?fetch("/api/bungie/profile",{cache:"no-store"}):null});',
  // The manifest read starts once the session says signed in (alongside the profile
  // fetch), so a signed-out visitor with an old cache doesn't deserialise it for nothing.
  'e.manifest=a.then(function(s){return s&&s.authenticated&&typeof indexedDB!=="undefined"?(' + READ_MANIFEST + ")():null});",
  "e.session.catch(function(){});e.profile.catch(function(){});e.manifest.catch(function(){});",
  "})();",
].join("");

/**
 * The response the bootstrap script started for `kind`, or undefined if there is none
 * (server render, a later refetch, or the early request failed — the caller then fetches
 * normally). Each early response is handed out once.
 */
export async function takeEarlyResponse(
  kind: "session" | "profile",
): Promise<Response | undefined> {
  if (typeof window === "undefined") return undefined;
  const early = window.__d2Early;
  const pending = early?.[kind];
  if (!early || !pending) return undefined;
  delete early[kind];
  try {
    return (await pending) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The cached manifest the bootstrap script started reading from IndexedDB, or undefined
 * if none was started / cache was cold / revision didn't match. Handed out once.
 */
export async function takeEarlyManifest(): Promise<EarlyManifest | undefined> {
  if (typeof window === "undefined") return undefined;
  const early = window.__d2Early;
  const pending = early?.manifest;
  if (!early || !pending) return undefined;
  delete early.manifest;
  try {
    return (await pending) ?? undefined;
  } catch {
    return undefined;
  }
}
