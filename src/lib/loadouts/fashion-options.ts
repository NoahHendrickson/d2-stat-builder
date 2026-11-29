// What the fashion picker offers: the ornaments and shaders a player has unlocked that
// fit a piece, or a class and slot. Built from the manifest's socket plug sets and the
// profile's unlocks (fashionUnlocksFromProfile). Nothing here is fetched.
import type { Manifest } from "@/lib/manifest/load";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { ArmorSlot } from "@/lib/armory/stats";
import {
  fashionKind,
  isDefaultFashion,
  plugSetHashes,
  type CosmeticSockets,
  type FashionKind,
} from "./fashion";

/** One pickable ornament or shader. */
export interface FashionOption {
  hash: number;
  kind: FashionKind;
  name: string;
  icon?: string;
  /** For an ornament, the game's own line ("…change the appearance of Mask of Fealty."). */
  description?: string;
  /** An exotic ornament: it goes on exotic pieces of its class and slot only. */
  exotic: boolean;
}

export interface FashionOptions {
  /** Universal ornaments: any legendary piece of the class and slot takes them (exotics too). */
  ornaments: FashionOption[];
  /** Exotic ornaments, offered under their own heading. Only exotic pieces take them. */
  exoticOrnaments: FashionOption[];
  /** Every unlocked shader. One list for all five slots. */
  shaders: FashionOption[];
}

const CLASS_KEY: Record<number, string> = { 0: "titan", 1: "hunter", 2: "warlock" };
const SLOT_KEY: Record<ArmorSlot, string> = {
  helmet: "head",
  arms: "arms",
  chest: "chest",
  legs: "legs",
  classItem: "class",
};

/**
 * Which picker heading an ornament category goes under for this class and slot, or
 * undefined when the first version leaves it out: the legacy `v300_armor_skins_*`
 * ornaments that fit one armor set only, and the defaults (offered as their own cell).
 */
export function ornamentGroup(
  category: string,
  classType: number,
  slot: ArmorSlot,
): "universal" | "exotic" | undefined {
  const cls = CLASS_KEY[classType];
  const part = SLOT_KEY[slot];
  if (!cls) return undefined;
  if (category === `armor_skins_${cls}_${part}`) return "universal";
  if (category === `armor_skins_${cls}_exotic_${part}`) return "exotic";
  if (slot === "helmet" && category === "armor_skins_shared_head") return "universal";
  return undefined;
}

/** A stored or offered plug as a picker cell; undefined when the manifest doesn't know it. */
export function fashionOptionFor(manifest: Manifest, hash: number): FashionOption | undefined {
  const def = manifest.def("DestinyInventoryItemDefinition", hash);
  const kind = fashionKind(manifest, hash);
  const name = def?.displayProperties?.name;
  if (!def || !kind || !name) return undefined;
  const category = def.plug?.plugCategoryIdentifier ?? "";
  return {
    hash,
    kind,
    name,
    ...(def.displayProperties.icon ? { icon: def.displayProperties.icon } : {}),
    ...(kind === "ornament" && def.displayProperties.description
      ? { description: def.displayProperties.description }
      : {}),
    exotic: category.includes("_exotic_"),
  };
}

interface Source {
  classType: number;
  slot: ArmorSlot;
  sockets: CosmeticSockets;
}

const byName = (a: FashionOption, b: FashionOption) => a.name.localeCompare(b.name);

function build(
  manifest: Manifest,
  sources: readonly Source[],
  unlocks: ReadonlySet<number> | undefined,
): FashionOptions {
  const ornaments: FashionOption[] = [];
  const exoticOrnaments: FashionOption[] = [];
  const shaders: FashionOption[] = [];
  const seenHash = new Set<number>();
  // Reissues share a name and icon under a new hash; one cell each is enough.
  const seenLook = new Set<string>();
  const offer = (hash: number, source: Source, kind: FashionKind) => {
    if (seenHash.has(hash) || isDefaultFashion(hash) || !unlocks?.has(hash)) return;
    seenHash.add(hash);
    const def = manifest.def("DestinyInventoryItemDefinition", hash);
    if (!def || def.redacted || def.plug?.isDummyPlug) return;
    const option = fashionOptionFor(manifest, hash);
    if (!option || option.kind !== kind) return;
    const look = `${kind}|${option.name}|${option.icon ?? ""}`;
    if (seenLook.has(look)) return;
    if (kind === "shader") {
      seenLook.add(look);
      shaders.push(option);
      return;
    }
    const group = ornamentGroup(def.plug?.plugCategoryIdentifier ?? "", source.classType, source.slot);
    if (!group) return;
    seenLook.add(look);
    (group === "exotic" ? exoticOrnaments : ornaments).push(option);
  };
  for (const source of sources) {
    for (const kind of ["ornament", "shader"] as const) {
      const plugSetHash = source.sockets[kind]?.plugSetHash;
      if (!plugSetHash) continue;
      for (const hash of plugSetHashes(manifest, plugSetHash)) offer(hash, source, kind);
    }
  }
  return {
    ornaments: ornaments.sort(byName),
    exoticOrnaments: exoticOrnaments.sort(byName),
    shaders: shaders.sort(byName),
  };
}

/** What fits this exact piece: an exotic piece also gets the exotic ornaments. */
export function fashionOptionsForPiece(
  manifest: Manifest,
  piece: Pick<ArmorPiece, "classType" | "slot" | "cosmeticSockets">,
  unlocks: ReadonlySet<number> | undefined,
): FashionOptions {
  const sockets = piece.cosmeticSockets;
  return build(
    manifest,
    sockets ? [{ classType: piece.classType, slot: piece.slot, sockets }] : [],
    unlocks,
  );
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
  const sources: Source[] = [];
  const seenSets = new Set<string>();
  for (const piece of pieces) {
    if (piece.slot !== slot || !piece.cosmeticSockets) continue;
    const ownClass = piece.classType === classType && classType !== 3;
    const sockets: CosmeticSockets = {
      ...(ownClass && piece.cosmeticSockets.ornament
        ? { ornament: piece.cosmeticSockets.ornament }
        : {}),
      ...(piece.cosmeticSockets.shader ? { shader: piece.cosmeticSockets.shader } : {}),
    };
    const key = `${sockets.ornament?.plugSetHash ?? ""}|${sockets.shader?.plugSetHash ?? ""}`;
    if (seenSets.has(key)) continue;
    seenSets.add(key);
    sources.push({ classType, slot, sockets });
  }
  return build(manifest, sources, unlocks);
}
