import {
  ITEM_TABLE_SHARDS,
  MANIFEST_CACHE_REVISION,
  MANIFEST_TABLES,
  type ManifestTables,
} from "@/lib/manifest/tables";

/**
 * The startup reads that gate everything else — the session check, the profile fetch,
 * and (on a warm load) the cached manifest from IndexedDB — are started by an inline
 * script in the root layout, before the app bundle has downloaded, parsed, and hydrated.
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

const REV_SUFFIX = JSON.stringify(`:${MANIFEST_CACHE_REVISION}`);
const SMALL_TABLES_JSON = JSON.stringify(
  MANIFEST_TABLES.filter((t) => t !== "DestinyInventoryItemDefinition"),
);

/** Inline bootstrap script (no dependencies). Keep in sync with the query functions. */
export const EARLY_FETCH_SCRIPT = [
  "(function(){",
  "var e=window.__d2Early={};",
  'e.session=fetch("/api/auth/session",{cache:"no-store"});',
  "var a=e.session.then(function(r){return r.ok?r.clone().json():null});",
  'e.profile=a.then(function(s){return s&&s.authenticated?fetch("/api/bungie/profile",{cache:"no-store"}):null});',
  // Start the local IndexedDB manifest read immediately in parallel with /api/auth/session
  // (no network, aborts upgrade so a cold/signed-out visit never creates an empty DB).
  'e.manifest=typeof indexedDB==="undefined"?Promise.resolve(null):new Promise(function(res){',
  "var done=function(v){res(v)};",
  'try{var o=indexedDB.open("stat-builder-manifest",1);',
  "o.onupgradeneeded=function(){try{o.transaction.abort()}catch(x){}done(null)};",
  "o.onerror=function(){done(null)};",
  "o.onsuccess=function(){",
  "var db=o.result;",
  'try{var tx=db.transaction(["meta","tables"],"readonly");',
  'var vr=tx.objectStore("meta").get("version");',
  "vr.onerror=function(){db.close();done(null)};",
  "vr.onsuccess=function(){",
  "var st=vr.result,sfx=",
  REV_SUFFIX,
  ";",
  'if(typeof st!=="string"||st.length<=sfx.length||st.slice(-sfx.length)!==sfx){db.close();done(null);return}',
  "var ts=",
  SMALL_TABLES_JSON,
  ",sh=",
  String(ITEM_TABLE_SHARDS),
  ',stT=tx.objectStore("tables"),out={},items={},left=ts.length+sh,ok=true;',
  'out.DestinyInventoryItemDefinition=items;',
  "var fin=function(){if(--left===0){db.close();done(ok?{stamp:st,tables:out}:null)}};",
  "for(var i=0;i<ts.length;i++){(function(t){",
  'var r=stT.get(st+"/"+t);',
  "r.onerror=function(){ok=false;fin()};",
  "r.onsuccess=function(){if(!r.result)ok=false;else out[t]=r.result;fin()};",
  "})(ts[i])}",
  "for(var k=0;k<sh;k++){(function(idx){",
  'var r=stT.get(st+"/DestinyInventoryItemDefinition#"+idx);',
  "r.onerror=function(){ok=false;fin()};",
  "r.onsuccess=function(){if(!r.result)ok=false;else Object.assign(items,r.result);fin()};",
  "})(k)}",
  "};",
  "}catch(x){db.close();done(null)}",
  "};",
  "}catch(x){done(null)}",
  "});",
  // Drop the cached manifest reference if the user turns out to be signed out.
  "a.then(function(s){if(!s||!s.authenticated)delete e.manifest}).catch(function(){});",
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
