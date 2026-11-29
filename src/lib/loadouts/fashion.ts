// Fashion: the ornament and shader a loadout puts on each armor piece.
//
// It's stored the way DIM stores it, in `loadout.parameters.modsByBucket`: armor bucket
// hash → a flat list of plug hashes. Which hash is the ornament and which the shader is
// read from the plug's category, the same way DIM reads it. A bucket with nothing stored
// is left alone on apply; the Default Ornament / Default Shader hashes strip a cosmetic.
// Every format rule for the field lives here: the strict parser for stored rows, and the
// lenient normalizer for DIM's looser data.
//
// Runtime imports are relative so the module runs under vitest.
import {
  COSMETIC_KINDS,
  cosmeticKind,
  cosmeticPlugFor,
  type CosmeticKind,
  type CosmeticPiece,
} from "../armory/cosmetics";
import { ARMOR_SLOTS, SLOT_BUCKETS, isArmorBucketHash, type ArmorSlot } from "../armory/stats";
import type { Manifest } from "../manifest/load";

/** A loadout stores at most one ornament and one shader per piece. */
export const MAX_FASHION_PER_BUCKET = COSMETIC_KINDS.length;

/** What a loadout puts on one piece. An absent kind leaves that socket alone. */
export type SlotFashion = Partial<Record<CosmeticKind, number>>;

/** The loadout's fashion by armor slot. A slot with nothing stored is absent. */
export type LoadoutFashion = Partial<Record<ArmorSlot, SlotFashion>>;

/** `modsByBucket` itself: armor bucket hash → plug hashes. */
export type ModsByBucket = Record<number, number[]>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The stored field, as the parser for saved rows checks it: keys are armor bucket hashes,
 * each list holds at most an ornament and a shader once repeats are dropped (which is
 * which needs the manifest, so readers sort that out). Empty lists and an empty map are
 * dropped (undefined); anything malformed is null.
 */
export function parseModsByBucket(v: unknown): ModsByBucket | null | undefined {
  if (!isObject(v)) return null;
  const out: ModsByBucket = {};
  for (const [key, list] of Object.entries(v)) {
    const bucket = Number(key);
    if (!Number.isInteger(bucket) || !isArmorBucketHash(bucket)) return null;
    if (!Array.isArray(list) || !list.every((h) => Number.isInteger(h))) return null;
    const unique = [...new Set(list as number[])];
    if (unique.length > MAX_FASHION_PER_BUCKET) return null;
    if (unique.length > 0) out[bucket] = unique;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Bring a foreign `modsByBucket` (from DIM) down to what a loadout here stores: armor
 * buckets only, the first ornament and first shader of each, nothing else.
 */
export function normalizeModsByBucket(manifest: Manifest, raw: unknown): ModsByBucket | undefined {
  if (!isObject(raw)) return undefined;
  const out: ModsByBucket = {};
  for (const [key, list] of Object.entries(raw)) {
    const bucket = Number(key);
    if (!Number.isInteger(bucket) || !isArmorBucketHash(bucket) || !Array.isArray(list)) continue;
    const ints = list.filter((h): h is number => Number.isInteger(h));
    const hashes = slotFashionHashes(slotFashionOf(manifest, ints));
    if (hashes.length > 0) out[bucket] = hashes;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** One bucket's plug list as an ornament and a shader: the first of each kind wins. */
export function slotFashionOf(manifest: Manifest, hashes: readonly number[]): SlotFashion {
  const out: SlotFashion = {};
  for (const hash of hashes) {
    const kind = cosmeticKind(manifest, hash);
    if (kind && out[kind] === undefined) out[kind] = hash;
  }
  return out;
}

/** A slot's fashion as the stored list: ornament first, then shader. Empty when unset. */
export function slotFashionHashes(fashion: SlotFashion | undefined): number[] {
  return COSMETIC_KINDS.flatMap((kind) => {
    const hash = fashion?.[kind];
    return hash !== undefined ? [hash] : [];
  });
}

/** The loadout's stored fashion, by slot. Plugs that are neither kind are skipped. */
export function loadoutFashion(manifest: Manifest, modsByBucket: ModsByBucket | undefined): LoadoutFashion {
  const out: LoadoutFashion = {};
  for (const slot of ARMOR_SLOTS) {
    const hashes = modsByBucket?.[SLOT_BUCKETS[slot]];
    if (!hashes?.length) continue;
    const fashion = slotFashionOf(manifest, hashes);
    if (slotFashionHashes(fashion).length > 0) out[slot] = fashion;
  }
  return out;
}

/**
 * `modsByBucket` with one slot's fashion replaced (an empty one clears the slot). The
 * other buckets are copied as they are, plugs this manifest can't read included.
 */
export function withSlotFashion(
  modsByBucket: ModsByBucket | undefined,
  slot: ArmorSlot,
  fashion: SlotFashion | undefined,
): ModsByBucket | undefined {
  const out: ModsByBucket = { ...modsByBucket };
  const hashes = slotFashionHashes(fashion);
  if (hashes.length > 0) out[SLOT_BUCKETS[slot]] = hashes;
  else delete out[SLOT_BUCKETS[slot]];
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Fashion carried onto new pieces (Update loadout from build): each slot keeps its
 * shader, and its ornament if the slot's new piece can take it. A slot whose piece isn't
 * known keeps everything; apply skips what doesn't fit. Other buckets are copied as is.
 */
export function fashionForPieces(
  manifest: Manifest,
  modsByBucket: ModsByBucket | undefined,
  pieceFor: (slot: ArmorSlot) => CosmeticPiece | undefined,
): ModsByBucket | undefined {
  let out = modsByBucket;
  for (const [slot, picks] of Object.entries(loadoutFashion(manifest, modsByBucket)) as [ArmorSlot, SlotFashion][]) {
    const piece = pieceFor(slot);
    if (picks.ornament === undefined || !piece) continue;
    if (cosmeticPlugFor(manifest, piece, picks.ornament) === undefined) {
      out = withSlotFashion(out, slot, { shader: picks.shader });
    }
  }
  return out;
}
