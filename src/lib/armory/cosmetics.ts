// Armor cosmetics: each piece's ornament and shader sockets, and the facts about the
// plugs that go in them. Loadouts store them as "fashion" (lib/loadouts/fashion.ts).
// Runtime imports are relative so the module runs under vitest.
import type { Manifest } from "../manifest/load";
import { plugSetHashes } from "./plug-sets";

/** "Default Ornament" (armor_skins_empty): restores a piece's own look. Checked against the manifest 2026-11-29. */
export const DEFAULT_ORNAMENT_HASH = 702981643;
/** "Default Shader": strips a shader. Checked against the manifest 2026-11-29. */
export const DEFAULT_SHADER_HASH = 4248210736;
/**
 * Every "restore defaults" plug a cosmetic socket can start with: the armor and shader
 * defaults, plus the two weapon Default Ornaments DIM also lists (2931483505, 1959648454).
 * None of them is ever an unlock.
 */
const DEFAULT_PLUG_HASHES: ReadonlySet<number> = new Set([
  DEFAULT_ORNAMENT_HASH,
  DEFAULT_SHADER_HASH,
  2931483505,
  1959648454,
]);
/**
 * Solstice glow plugs share the default ornament's `armor_skins_empty` category, but go in
 * a third cosmetic socket on old Solstice armor. They're neither an ornament nor a shader.
 */
const GLOW_PLUG_HASHES: ReadonlySet<number> = new Set([2965439266, 3807544519]);

const SHADER_CATEGORY = "shader";
const ORNAMENT_CATEGORY_PREFIX = "armor_skins_";

export type CosmeticKind = "ornament" | "shader";
export const COSMETIC_KINDS: readonly CosmeticKind[] = ["ornament", "shader"];

/** Each kind's "restore defaults" plug: what the picker's Default cell stores. */
export const DEFAULT_COSMETIC_HASH: Record<CosmeticKind, number> = {
  ornament: DEFAULT_ORNAMENT_HASH,
  shader: DEFAULT_SHADER_HASH,
};

/** One of a piece's two cosmetic sockets. Same field names as `ArmorSocket`. */
export interface CosmeticSocket {
  index: number;
  /** What the piece wears now. */
  plugHash?: number;
  /** The plug set listing what fits here, from the item definition. */
  plugSetHash?: number;
  /** The plug the definition starts the socket with: Default Ornament or Default Shader. */
  emptyPlugHash: number;
}

/** A piece's ornament and shader sockets. Either can be missing on unusual armor. */
export type CosmeticSockets = Partial<Record<CosmeticKind, CosmeticSocket>>;

/** The bit of a piece the fit check reads. */
export interface CosmeticPiece {
  itemHash: number;
  cosmeticSockets?: CosmeticSockets;
}

/** Ornament or shader, from a plug's category and hash; undefined for anything else. */
export function cosmeticKindOf(hash: number, category: string | undefined): CosmeticKind | undefined {
  if (!category) return undefined;
  if (category === SHADER_CATEGORY) return "shader";
  if (category.startsWith(ORNAMENT_CATEGORY_PREFIX) && !GLOW_PLUG_HASHES.has(hash)) return "ornament";
  return undefined;
}

/** `cosmeticKindOf` with the category looked up in the manifest. */
export function cosmeticKind(manifest: Manifest, hash: number): CosmeticKind | undefined {
  const category = manifest.def("DestinyInventoryItemDefinition", hash)?.plug?.plugCategoryIdentifier;
  return cosmeticKindOf(hash, category);
}

/** Is this a "restore defaults" plug (Default Ornament, Default Shader…)? */
export function isDefaultCosmetic(hash: number): boolean {
  return DEFAULT_PLUG_HASHES.has(hash);
}

/**
 * Can this ornament or shader go on this piece? It can when it's the socket's default, or
 * the socket's plug set lists it. That covers every rule the game has: ornaments are
 * locked to a class and slot, exotic ornaments go on exotics only, and legendary pieces
 * share one list per class and slot.
 */
export function cosmeticFits(manifest: Manifest, piece: CosmeticPiece, hash: number): boolean {
  const kind = cosmeticKind(manifest, hash);
  const socket = kind && piece.cosmeticSockets?.[kind];
  if (!socket) return false;
  return hash === socket.emptyPlugHash || plugSetHashes(manifest, socket.plugSetHash).has(hash);
}

/**
 * The plug to send for a loadout's ornament or shader on this piece, or undefined when it
 * doesn't fit. A transmog ornament made from this very piece has the piece's own item
 * hash; the game won't insert it on that piece, and the default ornament gives the same
 * look, so that goes instead (DIM does the same swap). The one fit rule for apply,
 * Update loadout and Choose outfit.
 */
export function cosmeticPlugFor(manifest: Manifest, piece: CosmeticPiece, hash: number): number | undefined {
  const ownLook = piece.cosmeticSockets?.ornament?.emptyPlugHash;
  if (hash === piece.itemHash && ownLook !== undefined) return ownLook;
  return cosmeticFits(manifest, piece, hash) ? hash : undefined;
}
