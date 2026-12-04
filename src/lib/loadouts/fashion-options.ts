// What the fashion picker offers: the ornaments and shaders a player has unlocked that
// fit a piece, or a class and slot. Built from the manifest's socket plug sets and the
// profile's unlocks (fashionUnlocksFromProfile). Nothing here is fetched.
import type { Manifest } from "@/lib/manifest/load";
import { memoByManifest } from "@/lib/manifest/memo";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { ArmorSlot } from "@/lib/armory/stats";
import type { ItemDef } from "@/lib/manifest/item-def";
import {
  COSMETIC_KINDS,
  cosmeticKindOf,
  isDefaultCosmetic,
  type CosmeticKind,
  type CosmeticSockets,
} from "@/lib/armory/cosmetics";
import { plugSetHashes } from "@/lib/armory/plug-sets";

/** One pickable ornament or shader. */
export interface FashionOption {
  hash: number;
  kind: CosmeticKind;
  name: string;
  icon?: string;
  /** For an ornament, the game's own line ("…change the appearance of Mask of Fealty."). */
  description?: string;
  /** An exotic ornament: it goes on exotic pieces of its class and slot only. */
  exotic: boolean;
}

export interface FashionOptions {
  /** Universal ornaments: any piece of the class and slot takes them. */
  ornaments: FashionOption[];
  /** Exotic ornaments, offered under their own heading. Only exotic pieces take them. */
  exoticOrnaments: FashionOption[];
  /** Every unlocked shader. One list for all five slots. */
  shaders: FashionOption[];
}

/** Universal ornaments' categories start with this; legacy set-only ones with `v300_`. */
const UNIVERSAL_ORNAMENT_PREFIX = "armor_skins_";
const EXOTIC_ORNAMENT_MARK = "_exotic_";

function optionFromDef(hash: number, def: ItemDef | undefined): FashionOption | undefined {
  const name = def?.displayProperties?.name;
  const category = def?.plug?.plugCategoryIdentifier;
  const kind = cosmeticKindOf(hash, category);
  if (!def || !kind || !name) return undefined;
  return {
    hash,
    kind,
    name,
    ...(def.displayProperties.icon ? { icon: def.displayProperties.icon } : {}),
    ...(kind === "ornament" && def.displayProperties.description
      ? { description: def.displayProperties.description }
      : {}),
    exotic: kind === "ornament" && !!category?.includes(EXOTIC_ORNAMENT_MARK),
  };
}

/** A stored or offered plug as a picker cell; undefined when the manifest doesn't know it. */
export function fashionOptionFor(manifest: Manifest, hash: number): FashionOption | undefined {
  return optionFromDef(hash, manifest.def("DestinyInventoryItemDefinition", hash));
}

const byName = (a: FashionOption, b: FashionOption) => a.name.localeCompare(b.name);

const NO_UNLOCKS = new Set<number>();
/**
 * build's answers per manifest, then per unlock set (the profile's, by identity), then by
 * the sockets' plug sets: opening the picker on another piece or card is a lookup.
 */
const optionsCache = memoByManifest(
  () => new WeakMap<ReadonlySet<number>, Map<string, FashionOptions>>(),
);

function cacheKey(sockets: readonly CosmeticSockets[]): string {
  let key = "";
  for (let i = 0; i < sockets.length; i++) {
    const s = sockets[i];
    if (i > 0) key += ";";
    key += `${s.ornament?.plugSetHash ?? ""},${s.shader?.plugSetHash ?? ""}`;
  }
  return key;
}

/**
 * Every unlocked plug the sockets' plug sets list. Plug-set membership already means the
 * right class and slot; the first version leaves out the defaults (offered as their own
 * cell) and the legacy `v300_armor_skins_*` ornaments that fit one armor set only.
 */
function build(
  manifest: Manifest,
  sockets: readonly CosmeticSockets[],
  unlocks: ReadonlySet<number> | undefined,
): FashionOptions {
  const unlockKey = unlocks ?? NO_UNLOCKS;
  const byUnlocks = optionsCache(manifest);
  let byKey = byUnlocks.get(unlockKey);
  if (!byKey) {
    byKey = new Map();
    byUnlocks.set(unlockKey, byKey);
  }
  const key = cacheKey(sockets);
  const cached = byKey.get(key);
  if (cached) return cached;

  const out: FashionOptions = { ornaments: [], exoticOrnaments: [], shaders: [] };
  const seenHash = new Set<number>();
  // Reissues share a name and icon under a new hash; one cell each is enough.
  const seenLook = new Set<string>();
  for (const socketsOfPiece of sockets) {
    for (const kind of COSMETIC_KINDS) {
      for (const hash of plugSetHashes(manifest, socketsOfPiece[kind]?.plugSetHash)) {
        if (seenHash.has(hash) || isDefaultCosmetic(hash) || !unlocks?.has(hash)) continue;
        seenHash.add(hash);
        const def = manifest.def("DestinyInventoryItemDefinition", hash);
        if (!def || def.redacted || def.plug?.isDummyPlug) continue;
        if (kind === "ornament" && !def.plug?.plugCategoryIdentifier?.startsWith(UNIVERSAL_ORNAMENT_PREFIX)) continue;
        const option = optionFromDef(hash, def);
        if (option?.kind !== kind) continue;
        const look = `${kind}|${option.name}|${option.icon ?? ""}`;
        if (seenLook.has(look)) continue;
        seenLook.add(look);
        (kind === "shader" ? out.shaders : option.exotic ? out.exoticOrnaments : out.ornaments).push(option);
      }
    }
  }
  out.ornaments.sort(byName);
  out.exoticOrnaments.sort(byName);
  out.shaders.sort(byName);
  byKey.set(key, out);
  return out;
}

/** What fits this exact piece: an exotic piece also gets the exotic ornaments. */
export function fashionOptionsForPiece(
  manifest: Manifest,
  piece: Pick<ArmorPiece, "cosmeticSockets">,
  unlocks: ReadonlySet<number> | undefined,
): FashionOptions {
  return build(manifest, piece.cosmeticSockets ? [piece.cosmeticSockets] : [], unlocks);
}

/**
 * What fits a class and slot, for an outfit that isn't tied to one piece: the union of
 * what the player's own pieces of that class and slot take. Their legendary pieces share
 * one ornament list and their exotics another, so a player with both sees both.
 * Shaders fit every piece, so any class's pieces in the slot supply those; an outfit
 * for any class (3) offers shaders only.
 */
export function fashionOptionsForSlot(
  manifest: Manifest,
  pieces: readonly Pick<ArmorPiece, "classType" | "slot" | "cosmeticSockets">[],
  classType: number,
  slot: ArmorSlot,
  unlocks: ReadonlySet<number> | undefined,
): FashionOptions {
  const sources: CosmeticSockets[] = [];
  const seenSets = new Set<string>();
  for (const piece of pieces) {
    if (piece.slot !== slot || !piece.cosmeticSockets) continue;
    const ownClass = piece.classType === classType && classType !== 3;
    const { ornament, shader } = piece.cosmeticSockets;
    const sockets: CosmeticSockets = {
      ...(ownClass && ornament ? { ornament } : {}),
      ...(shader ? { shader } : {}),
    };
    const key = `${sockets.ornament?.plugSetHash ?? ""}|${sockets.shader?.plugSetHash ?? ""}`;
    if (seenSets.has(key)) continue;
    seenSets.add(key);
    sources.push(sockets);
  }
  return build(manifest, sources, unlocks);
}
