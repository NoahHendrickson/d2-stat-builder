// "Update loadout" from the optimizer: put a fresh build's armor and stat mods into a
// saved loadout while keeping everything the build doesn't decide — weapons, artifact
// and its perks, other equipped items, mods that aren't stat, tuning or artifice mods,
// the subclass's Super, abilities and aspects, and the fashion. Runtime imports are relative so the
// module runs under vitest.
import { ARMOR_BUCKETS, plugKindForCategory } from "../armory/stats";
import type { DimLoadout, DimLoadoutItem } from "../dim/loadout-link";
import type { Manifest } from "../manifest/load";
import { subclassFromItemHash } from "../dim/subclasses";
import { subclassOptions, withSubclassPlugs } from "./subclass";
import { fashionForPieces, type ModsByBucket } from "./fashion";
import type { CosmeticPiece } from "../armory/cosmetics";
import type { ArmorSlot } from "../armory/stats";

export interface UpdateFromBuildLookups {
  /** True for an armor piece (the build replaces every one of them). */
  isArmor: (ref: DimLoadoutItem) => boolean;
  /** True for a mod the optimizer places (stat, tuning, artifice): the build's copy wins. */
  isBuildMod: (hash: number) => boolean;
  /** `item` with its fragment sockets set to `hashes` (the rest emptied). */
  withFragments: (item: DimLoadoutItem, hashes: number[]) => DimLoadoutItem;
  /**
   * The saved fashion carried onto the build's armor: an ornament its new piece can't
   * take is dropped. Absent: the fashion is kept as it is.
   */
  keepFashion?: (modsByBucket: ModsByBucket, armor: readonly DimLoadoutItem[]) => ModsByBucket | undefined;
}

/** The builder's subclass: which one, and the fragments its stat math used. */
export interface BuilderSubclass {
  itemHash: number;
  fragmentHashes: number[];
}

const isSubclass = (ref: DimLoadoutItem) => subclassFromItemHash(ref.hash) !== undefined;

/**
 * `build` is the dim-api loadout a build card makes (armor, a fragments-only subclass
 * carrier, the optimizer's mods); `existing` is the saved one being updated. The
 * result keeps `existing`'s id and artifact perks. Its subclass is the saved one with
 * the builder's fragments (they're part of the build's stats); if the builder is on a
 * different subclass, the builder's wins.
 */
export function mergeBuildIntoLoadout(
  existing: DimLoadout,
  build: DimLoadout,
  builderSubclass: BuilderSubclass | undefined,
  { isArmor, isBuildMod, withFragments, keepFashion }: UpdateFromBuildLookups,
): DimLoadout {
  const saved = existing.equipped.find(isSubclass);
  const carrier = build.equipped.find(isSubclass);
  const subclass = !builderSubclass
    ? (saved ?? carrier)
    : saved?.hash === builderSubclass.itemHash
      ? withFragments(saved, builderSubclass.fragmentHashes)
      : (carrier ?? { hash: builderSubclass.itemHash });
  const equipped = [
    ...build.equipped.filter((ref) => !isSubclass(ref)),
    ...existing.equipped.filter((ref) => !isArmor(ref) && !isSubclass(ref)),
    ...(subclass ? [subclass] : []),
  ];
  const mods = [
    ...build.parameters.mods,
    ...existing.parameters.mods.filter((hash) => !isBuildMod(hash)),
  ];
  const artifactUnlocks =
    existing.parameters.artifactUnlocks ?? build.parameters.artifactUnlocks;
  // A build card has no fashion; the saved loadout's ornaments and shaders stay, minus
  // an ornament a new piece can't take.
  const savedFashion = existing.parameters.modsByBucket;
  const modsByBucket =
    savedFashion && keepFashion
      ? keepFashion(savedFashion, build.equipped.filter(isArmor))
      : savedFashion;
  return {
    ...build,
    id: existing.id,
    equipped,
    unequipped: existing.unequipped,
    parameters: {
      ...build.parameters,
      mods,
      ...(artifactUnlocks ? { artifactUnlocks } : {}),
      ...(modsByBucket ? { modsByBucket } : {}),
    },
  };
}

/** The lookups, read from the manifest (and the live armory for instances). */
export function updateLookups(
  manifest: Manifest,
  classType: number,
  isOwnedArmor: (instanceId: string) => boolean,
  /** The live piece behind an instance id, so fashion can check what fits it. */
  pieceOf?: (instanceId: string) => (CosmeticPiece & { slot: ArmorSlot }) | undefined,
): UpdateFromBuildLookups {
  const def = (hash: number) => manifest.def("DestinyInventoryItemDefinition", hash);
  return {
    isArmor: (ref) => {
      if (ref.id !== undefined && isOwnedArmor(ref.id)) return true;
      const bucket = def(ref.hash)?.inventory?.bucketTypeHash;
      return bucket !== undefined && bucket in ARMOR_BUCKETS;
    },
    isBuildMod: (hash) => {
      const kind = plugKindForCategory(def(hash)?.plug?.plugCategoryIdentifier ?? "");
      return kind === "general" || kind === "tuning" || kind === "artifice";
    },
    withFragments: (item, hashes) => {
      const subclass = subclassFromItemHash(item.hash);
      return subclass
        ? withSubclassPlugs(item, subclassOptions(manifest, classType, subclass).fragments, hashes)
        : item;
    },
    keepFashion: (modsByBucket, armor) => {
      const bySlot = new Map<ArmorSlot, CosmeticPiece>();
      for (const ref of armor) {
        const piece = ref.id !== undefined ? pieceOf?.(ref.id) : undefined;
        if (piece) bySlot.set(piece.slot, piece);
      }
      return fashionForPieces(manifest, modsByBucket, (slot) => bySlot.get(slot));
    },
  };
}
