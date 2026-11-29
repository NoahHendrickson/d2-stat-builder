// Fashion's part of an apply: which ornament and shader go into which socket, and what
// is skipped (and why). Fit and unlocks are decided from the page's copy of the profile;
// the server then diffs the targets against the live sockets (apply-targets.ts), and
// there decides what a socket keeps because it couldn't be put back.
//
// Runtime imports are relative so the module runs under vitest.
import {
  COSMETIC_KINDS,
  cosmeticKind,
  cosmeticPlugFor,
  isDefaultCosmetic,
  type CosmeticSockets,
} from "../armory/cosmetics";
import { ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
import type { Manifest } from "../manifest/load";
import type { CosmeticTarget } from "./apply-targets";
import { isEquippedOn } from "./equipped-gear";
import { loadoutFashion, type ModsByBucket } from "./fashion";

/** The bit of a piece fashion's apply reads. */
export interface FashionApplyPiece {
  instanceId: string;
  itemHash: number;
  name: string;
  slot: ArmorSlot;
  location: string;
  characterId?: string;
  cosmeticSockets?: CosmeticSockets;
}

export interface FashionApplyPlan {
  /** One per piece that gets anything, in slot order. */
  targets: CosmeticTarget[];
  /** A line for the apply card for every pick that can't be applied. */
  skipped: string[];
}

const SLOT_NAMES: Record<ArmorSlot, string> = {
  helmet: "helmet",
  arms: "arms",
  chest: "chest armor",
  legs: "leg armor",
  classItem: "class item",
};

/**
 * A worn shader the player might not get back once it's replaced: one that isn't a
 * default and isn't known to be unlocked (when the unlocks aren't known at all, none
 * is). Sent as the socket's `protect`, so the server keeps it if the piece still wears it.
 */
function unrecoverableShader(
  manifest: Manifest,
  worn: number | undefined,
  unlocks: ReadonlySet<number> | undefined,
): number | undefined {
  if (worn === undefined || isDefaultCosmetic(worn) || cosmeticKind(manifest, worn) !== "shader") return undefined;
  return unlocks?.has(worn) ? undefined : worn;
}

/**
 * Plan a loadout's fashion onto the pieces it goes on: in each slot the loadout's own
 * piece (`loadoutPieces`), or else what the character wears there now (from `owned`), the
 * way DIM picks them. A pick is skipped, with a line saying why, when nothing is in that
 * slot, the piece has no socket of that kind, it doesn't fit the piece, or it isn't
 * unlocked any more (when the unlocks are known).
 */
export function planFashionApply({
  modsByBucket,
  loadoutPieces,
  owned,
  characterId,
  manifest,
  unlocks,
}: {
  modsByBucket: ModsByBucket | undefined;
  loadoutPieces: readonly FashionApplyPiece[];
  owned: readonly FashionApplyPiece[];
  characterId: string;
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
}): FashionApplyPlan {
  const out: FashionApplyPlan = { targets: [], skipped: [] };
  const fashion = loadoutFashion(manifest, modsByBucket);
  if (Object.keys(fashion).length === 0) return out;

  const pieces: Partial<Record<ArmorSlot, FashionApplyPiece>> = {};
  for (const p of owned) if (isEquippedOn(p, characterId)) pieces[p.slot] = p;
  for (const p of loadoutPieces) pieces[p.slot] = p;

  const nameOf = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? "A cosmetic";
  const unlocked = (hash: number) => !unlocks || isDefaultCosmetic(hash) || unlocks.has(hash);

  for (const slot of ARMOR_SLOTS) {
    const picks = fashion[slot];
    if (!picks) continue;
    const piece = pieces[slot];
    const sockets: CosmeticTarget["sockets"] = [];
    for (const kind of COSMETIC_KINDS) {
      const hash = picks[kind];
      if (hash === undefined) continue;
      if (!piece) {
        out.skipped.push(`${nameOf(hash)}: nothing is equipped as your ${SLOT_NAMES[slot]}`);
        continue;
      }
      const socket = piece.cosmeticSockets?.[kind];
      if (!socket) {
        out.skipped.push(`${nameOf(hash)}: ${piece.name} has no ${kind} socket`);
        continue;
      }
      const plug = cosmeticPlugFor(manifest, piece, hash);
      if (plug === undefined) {
        out.skipped.push(`${nameOf(hash)} doesn't fit ${piece.name}`);
        continue;
      }
      if (!unlocked(plug)) {
        out.skipped.push(`${nameOf(hash)} isn't unlocked on your account`);
        continue;
      }
      const current = socket.plugHash;
      const protect = kind === "shader" ? unrecoverableShader(manifest, current, unlocks) : undefined;
      sockets.push({
        index: socket.index,
        plug,
        ...(current !== undefined ? { current } : {}),
        ...(protect !== undefined && protect !== plug ? { protect } : {}),
      });
    }
    if (piece && sockets.length > 0) {
      out.targets.push({ kind: "cosmetic", itemInstanceId: piece.instanceId, sockets });
    }
  }
  return out;
}
