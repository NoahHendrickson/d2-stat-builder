// Fashion: the ornament and shader a loadout puts on each armor piece.
//
// It's stored the way DIM stores it, in `loadout.parameters.modsByBucket`: armor bucket
// hash → a flat list of plug hashes. Which hash is the ornament and which the shader is
// read from the plug's category, the same way DIM reads it. A bucket with nothing stored
// is left alone on apply; the Default Ornament / Default Shader hashes strip a cosmetic.
//
// Runtime imports are relative so the module runs under vitest.
import { ARMOR_BUCKETS, ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
import type { Manifest } from "../manifest/load";

/** "Default Ornament" (armor_skins_empty): restores a piece's own look. Checked against the manifest 2026-11-29. */
export const DEFAULT_ORNAMENT_HASH = 702981643;
/** "Default Shader": strips a shader. Checked against the manifest 2026-11-29. */
export const DEFAULT_SHADER_HASH = 4248210736;
/**
 * Solstice glow plugs share the default ornament's `armor_skins_empty` category, but go in
 * a third cosmetic socket on old Solstice armor. They're neither an ornament nor a shader.
 */
const GLOW_PLUG_HASHES = new Set([2965439266, 3807544519]);

/** A loadout stores at most one ornament and one shader per piece. */
export const MAX_FASHION_PER_BUCKET = 2;

export type FashionKind = "ornament" | "shader";

/** What a loadout puts on one piece. An absent kind leaves that socket alone. */
export interface SlotFashion {
  ornament?: number;
  shader?: number;
}

/** The loadout's fashion by armor slot. A slot with nothing stored is absent. */
export type LoadoutFashion = Partial<Record<ArmorSlot, SlotFashion>>;

/** `modsByBucket` itself: armor bucket hash → plug hashes. */
export type ModsByBucket = Record<number, number[]>;

const SHADER_CATEGORY = "shader";
const ORNAMENT_CATEGORY_PREFIX = "armor_skins_";

/** The bucket hash of each armor slot (the inverse of ARMOR_BUCKETS). */
export const ARMOR_BUCKET_BY_SLOT = Object.fromEntries(
  Object.entries(ARMOR_BUCKETS).map(([bucket, slot]) => [slot, Number(bucket)]),
) as Record<ArmorSlot, number>;

/** Is this one of the five armor bucket hashes? */
export function isArmorBucketHash(hash: number): boolean {
  return Object.hasOwn(ARMOR_BUCKETS, hash);
}

/** Ornament or shader, from a plug's category and hash; undefined for anything else. */
export function fashionKindOf(hash: number, category: string | undefined): FashionKind | undefined {
  if (!category) return undefined;
  if (category === SHADER_CATEGORY) return "shader";
  if (category.startsWith(ORNAMENT_CATEGORY_PREFIX) && !GLOW_PLUG_HASHES.has(hash)) return "ornament";
  return undefined;
}

/** `fashionKindOf` with the category looked up in the manifest. */
export function fashionKind(manifest: Manifest, hash: number): FashionKind | undefined {
  const category = manifest.def("DestinyInventoryItemDefinition", hash)?.plug?.plugCategoryIdentifier;
  return fashionKindOf(hash, category);
}

export type KindOf = (hash: number) => FashionKind | undefined;

/** A kind lookup bound to a manifest. */
export const kindIn = (manifest: Manifest): KindOf => (hash) => fashionKind(manifest, hash);

/** One bucket's plug list as an ornament and a shader: the first of each kind wins. */
export function slotFashionOf(hashes: readonly number[], kindOf: KindOf): SlotFashion {
  const out: SlotFashion = {};
  for (const hash of hashes) {
    const kind = kindOf(hash);
    if (kind && out[kind] === undefined) out[kind] = hash;
  }
  return out;
}

/** A slot's fashion as the stored list: ornament first, then shader. Empty when unset. */
export function slotFashionHashes(fashion: SlotFashion | undefined): number[] {
  const out: number[] = [];
  if (fashion?.ornament !== undefined) out.push(fashion.ornament);
  if (fashion?.shader !== undefined) out.push(fashion.shader);
  return out;
}

/** The loadout's stored fashion, by slot. Unknown buckets and plugs are skipped. */
export function loadoutFashion(
  modsByBucket: ModsByBucket | undefined,
  kindOf: KindOf,
): LoadoutFashion {
  const out: LoadoutFashion = {};
  for (const slot of ARMOR_SLOTS) {
    const hashes = modsByBucket?.[ARMOR_BUCKET_BY_SLOT[slot]];
    if (!hashes?.length) continue;
    const fashion = slotFashionOf(hashes, kindOf);
    if (fashion.ornament !== undefined || fashion.shader !== undefined) out[slot] = fashion;
  }
  return out;
}

/** Fashion by slot back to `modsByBucket`; undefined when nothing is stored. */
export function modsByBucketOf(fashion: LoadoutFashion): ModsByBucket | undefined {
  const out: ModsByBucket = {};
  for (const slot of ARMOR_SLOTS) {
    const hashes = slotFashionHashes(fashion[slot]);
    if (hashes.length > 0) out[ARMOR_BUCKET_BY_SLOT[slot]] = hashes;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `modsByBucket` with one slot's fashion replaced (an empty one clears the slot). */
export function withSlotFashion(
  modsByBucket: ModsByBucket | undefined,
  slot: ArmorSlot,
  fashion: SlotFashion | undefined,
  kindOf: KindOf,
): ModsByBucket | undefined {
  return modsByBucketOf({ ...loadoutFashion(modsByBucket, kindOf), [slot]: fashion });
}

/**
 * Bring a foreign `modsByBucket` (from DIM) down to what a loadout here stores: armor
 * buckets only, the first ornament and first shader of each, nothing else.
 */
export function normalizeModsByBucket(raw: unknown, kindOf: KindOf): ModsByBucket | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: ModsByBucket = {};
  for (const [key, list] of Object.entries(raw)) {
    const bucket = Number(key);
    if (!Number.isInteger(bucket) || !isArmorBucketHash(bucket) || !Array.isArray(list)) continue;
    const hashes = slotFashionHashes(
      slotFashionOf(list.filter((h): h is number => Number.isInteger(h)), kindOf),
    );
    if (hashes.length > 0) out[bucket] = hashes;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** True when the loadout stores any fashion at all. */
export function hasFashion(modsByBucket: ModsByBucket | undefined): boolean {
  return !!modsByBucket && Object.values(modsByBucket).some((list) => list.length > 0);
}

/** One of a piece's two cosmetic sockets (see `CosmeticSockets`). */
export interface CosmeticSocket {
  index: number;
  /** What the piece wears now. */
  plugHash?: number;
  /** The plug set listing what fits here, from the item definition. */
  plugSetHash?: number;
  /** The socket's default plug: Default Ornament or Default Shader. */
  defaultPlugHash?: number;
}

/** A piece's ornament and shader sockets. Either can be missing on unusual armor. */
export type CosmeticSockets = Partial<Record<FashionKind, CosmeticSocket>>;

/** The bit of a piece the fit check reads. */
export interface FashionPiece {
  itemHash: number;
  cosmeticSockets?: CosmeticSockets;
}

const plugSetMembers = new WeakMap<Manifest, Map<number, ReadonlySet<number>>>();

/** Every plug a plug set lists, memoized per manifest. */
export function plugSetHashes(manifest: Manifest, plugSetHash: number): ReadonlySet<number> {
  let byManifest = plugSetMembers.get(manifest);
  if (!byManifest) {
    byManifest = new Map();
    plugSetMembers.set(manifest, byManifest);
  }
  let set = byManifest.get(plugSetHash);
  if (!set) {
    const items = manifest.def("DestinyPlugSetDefinition", plugSetHash)?.reusablePlugItems ?? [];
    set = new Set(items.map((p) => p.plugItemHash));
    byManifest.set(plugSetHash, set);
  }
  return set;
}

/**
 * Can this ornament or shader go on this piece? It can when it's the socket's default, or
 * the socket's plug set lists it. That covers every rule the game has: ornaments are
 * locked to a class and slot, exotic ornaments go on exotics only, and legendary pieces
 * share one list per class and slot.
 */
export function fashionFits(manifest: Manifest, piece: FashionPiece, hash: number): boolean {
  const kind = fashionKind(manifest, hash);
  if (!kind) return false;
  const socket = piece.cosmeticSockets?.[kind];
  if (!socket) return false;
  if (hash === socket.defaultPlugHash) return true;
  if (hash === (kind === "ornament" ? DEFAULT_ORNAMENT_HASH : DEFAULT_SHADER_HASH)) return true;
  return socket.plugSetHash !== undefined && plugSetHashes(manifest, socket.plugSetHash).has(hash);
}

/**
 * The plug to send for an ornament. A transmog ornament made from this very piece has the
 * piece's own item hash; the game won't insert it on that piece, and the default ornament
 * gives the same look. (DIM does the same swap.)
 */
export function ornamentInsertHash(piece: FashionPiece, hash: number): number {
  if (hash !== piece.itemHash) return hash;
  return piece.cosmeticSockets?.ornament?.defaultPlugHash ?? DEFAULT_ORNAMENT_HASH;
}

/** Is this the Default Ornament or Default Shader, the plugs that strip a cosmetic? */
export function isDefaultFashion(hash: number): boolean {
  return hash === DEFAULT_ORNAMENT_HASH || hash === DEFAULT_SHADER_HASH;
}
