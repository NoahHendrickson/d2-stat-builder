// Fashion's part of an apply: which ornament and shader go into which socket, and what
// is skipped (and why). Everything here is decided from the page's copy of the profile;
// the server then diffs the targets against the live sockets (apply-targets.ts).
//
// Runtime imports are relative so the module runs under vitest.
import { ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
import type { Manifest } from "../manifest/load";
import type { CosmeticTarget } from "./apply-targets";
import {
  COSMETIC_KINDS,
  cosmeticFits,
  cosmeticKind,
  isDefaultCosmetic,
  ornamentInsertHash,
  type CosmeticSockets,
} from "../armory/cosmetics";
import { loadoutFashion, type ModsByBucket } from "./fashion";

/** The bit of a piece fashion's apply reads. */
export interface FashionApplyPiece {
  instanceId: string;
  itemHash: number;
  name: string;
  slot: ArmorSlot;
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
 * Plan a loadout's fashion onto the pieces it goes on: `pieces` has the piece for each
 * slot (the loadout's own, or whatever the character wears there). A pick is skipped,
 * with a line saying why, when:
 * - nothing is in that slot, or the piece has no socket of that kind;
 * - it doesn't fit the piece (a legendary ornament on an exotic, another class's…);
 * - it isn't unlocked any more (when the unlocks are known);
 * - the piece wears a shader the player hasn't unlocked: replacing it would lose it.
 * A plug the piece already wears is still sent: the server finds it in place and
 * reports it so, from the live sockets.
 */
export function planFashionApply({
  modsByBucket,
  pieces,
  manifest,
  unlocks,
}: {
  modsByBucket: ModsByBucket | undefined;
  pieces: Partial<Record<ArmorSlot, FashionApplyPiece>>;
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
}): FashionApplyPlan {
  const fashion = loadoutFashion(manifest, modsByBucket);
  const nameOf = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? "A cosmetic";
  const unlocked = (hash: number) => !unlocks || isDefaultCosmetic(hash) || unlocks.has(hash);
  const out: FashionApplyPlan = { targets: [], skipped: [] };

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
      if (!cosmeticFits(manifest, piece, hash) && hash !== piece.itemHash) {
        out.skipped.push(`${nameOf(hash)} doesn't fit ${piece.name}`);
        continue;
      }
      // A transmog of the piece itself goes in as the default ornament (same look).
      const plug = kind === "ornament" ? ornamentInsertHash(piece, hash) : hash;
      if (!unlocked(plug)) {
        out.skipped.push(`${nameOf(hash)} isn't unlocked on your account`);
        continue;
      }
      const current = socket.plugHash;
      if (
        kind === "shader" &&
        unlocks &&
        current !== undefined &&
        current !== hash &&
        !unlocked(current) &&
        cosmeticKind(manifest, current) === "shader"
      ) {
        out.skipped.push(
          `Kept ${nameOf(current)} on ${piece.name}: it isn't unlocked, so it couldn't be put back`,
        );
        continue;
      }
      sockets.push({ index: socket.index, plug, ...(current !== undefined ? { current } : {}) });
    }
    if (piece && sockets.length > 0) {
      out.targets.push({ kind: "cosmetic", itemInstanceId: piece.instanceId, sockets });
    }
  }
  return out;
}
