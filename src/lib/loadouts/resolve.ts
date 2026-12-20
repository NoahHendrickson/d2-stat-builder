// Resolve a saved loadout's item references against the live armory + manifest for
// display and apply. Mirrors DIM's ResolvedLoadoutItem: an item the player no longer
// owns still renders (from its definition) but is flagged `missing`. Equip leaves it out;
// anything that writes an in-game slot waits until every armor piece resolves.
//
// Runtime imports are relative so the module runs under vitest.
import type { ArmorPiece } from "../armory/normalize";
import type { Subclass } from "../armory/fragments";
import { isSyntheticClassItemId } from "../armory/exotic-class-perks";
import { ARMOR_BUCKETS, ARMOR_SLOTS, type ArmorSlot } from "../armory/stats";
import { WEAPON_BUCKETS, WEAPON_SLOTS, type LoadoutWeapon, type WeaponSlot } from "../armory/weapons";
import { ARTIFACT_BUCKET } from "../armory/artifact-items";
import type { DimLoadout, DimLoadoutItem } from "../dim/loadout-link";
import { ABILITY_KINDS, ASPECT_SOCKET_COUNT, FRAGMENT_SOCKET_COUNT, FRAGMENT_SOCKET_START, SUBCLASS_FAKE_ID, SUPER_SOCKET_COUNT, aspectSocketStart, subclassFromItemHash, type AbilityKind } from "../dim/subclasses";
import { abilitySocketIndex, selectedSubclassPlugs } from "./subclass";

/** The manifest access this module needs (keeps tests free of a full Manifest). */
export interface DefLookup {
  def(
    table: "DestinyInventoryItemDefinition" | "DestinySocketTypeDefinition",
    hash: number | undefined | null,
  ):
    | {
        displayProperties?: { name?: string; icon?: string };
        inventory?: { bucketTypeHash?: number };
        sockets?: { socketEntries: { singleInitialItemHash: number; socketTypeHash?: number }[] };
        socketCategoryHash?: number;
        plugWhitelist?: { categoryIdentifier: string }[];
        plug?: { plugCategoryIdentifier?: string };
      }
    | undefined;
}

export interface ResolvedArmorItem {
  ref: DimLoadoutItem;
  /** The live piece, when the instance is still in the armory. */
  piece?: ArmorPiece;
  name: string;
  icon?: string;
  /** Slot from the live piece, else from the definition's bucket. */
  slot?: ArmorSlot;
  missing: boolean;
}

export interface ResolvedWeaponItem {
  ref: DimLoadoutItem;
  /** The live weapon, when the instance is still on the account. */
  weapon?: LoadoutWeapon;
  name: string;
  icon?: string;
  slot: WeaponSlot;
  missing: boolean;
}

export interface ResolvedSubclass {
  itemHash: number;
  subclass?: Subclass;
  /** Fragment plug hashes from the carrier's socketOverrides, in socket order. */
  fragmentHashes: number[];
  aspectHashes: number[];
  /** Super plug hash when the loadout specifies one. */
  superHash?: number;
  /** Every ability the loadout pins (Super included), by kind. Unpinned kinds are absent. */
  abilityHashes: Partial<Record<AbilityKind, number>>;
  socketOverrides: Record<number, number>;
}

/**
 * The loadout's artifact (Artifacts 2.0). Matched by item hash on the character it is
 * applied to, so it never counts as missing.
 */
export interface ResolvedArtifact {
  ref: DimLoadoutItem;
  itemHash: number;
  name: string;
  icon?: string;
  /** Picked perks, in socket order. */
  perks: number[];
}

export interface ResolvedLoadout {
  /** Armor entries in ARMOR_SLOTS order where the slot is known; unknown slots last. */
  armor: ResolvedArmorItem[];
  /** The loadout's weapons (optional — an armor-only loadout has none), in slot order. */
  weapons: ResolvedWeaponItem[];
  subclass?: ResolvedSubclass;
  artifact?: ResolvedArtifact;
  /** True when any armor piece or weapon failed to resolve to a live instance. */
  missing: boolean;
  /**
   * Every armor piece resolved and none is a synthetic (theoretical) roll. A missing weapon
   * doesn't count against it.
   */
  actionable: boolean;
  /**
   * An in-game slot can hold it: nothing is missing, weapons included. A slot saves what is
   * worn, so it would keep whatever is in a missing item's place.
   */
  saveable: boolean;
  /**
   * Equip can put on what's left: at least one armor piece resolved, and none is a
   * synthetic roll (saved without an instance id). Missing armor and weapons are skipped.
   */
  equippable: boolean;
}

export function resolveLoadout(
  loadout: DimLoadout,
  pieceMap: ReadonlyMap<string, ArmorPiece>,
  manifest: DefLookup,
  weaponMap?: ReadonlyMap<string, LoadoutWeapon>,
): ResolvedLoadout {
  const armor: ResolvedArmorItem[] = [];
  const weapons: ResolvedWeaponItem[] = [];
  let subclass: ResolvedSubclass | undefined;
  let artifact: ResolvedArtifact | undefined;

  for (const ref of loadout.equipped) {
    const sc = subclassFromItemHash(ref.hash);
    if (sc || ref.id === SUBCLASS_FAKE_ID) {
      // Subclass carrier — fragments live in socketOverrides from the subclass's first
      // fragment socket onward.
      const start = sc ? FRAGMENT_SOCKET_START[sc] : 0;
      const sockets = manifest.def("DestinyInventoryItemDefinition", ref.hash)?.sockets?.socketEntries;
      // Sockets in a group share one empty plug — the group's first socket's initial plug.
      const group = (start: number, count: number) => ({ start, count, emptyHash: sockets?.[start]?.singleInitialItemHash });
      const fragmentHashes = selectedSubclassPlugs(ref, group(start, FRAGMENT_SOCKET_COUNT));
      const aspectHashes = sc ? selectedSubclassPlugs(ref, group(aspectSocketStart(sc), ASPECT_SOCKET_COUNT)) : [];
      const abilityHashes: Partial<Record<AbilityKind, number>> = {};
      for (const kind of ABILITY_KINDS) {
        const start = abilitySocketIndex(manifest, ref.hash, kind);
        // Ability sockets have no empty plug: the initial plug is the default ability
        // (Marksman's Dodge), so a loadout that picks it must still show it.
        const hash = start !== undefined ? selectedSubclassPlugs(ref, { start, count: SUPER_SOCKET_COUNT, emptyHash: undefined })[0] : undefined;
        if (hash !== undefined) abilityHashes[kind] = hash;
      }
      subclass = { itemHash: ref.hash, subclass: sc, fragmentHashes, aspectHashes, superHash: abilityHashes.super, abilityHashes, socketOverrides: ref.socketOverrides ?? {} };
      continue;
    }
    const piece = ref.id ? pieceMap.get(ref.id) : undefined;
    const def = manifest.def("DestinyInventoryItemDefinition", ref.hash);
    if (!piece && def?.inventory?.bucketTypeHash === ARTIFACT_BUCKET) {
      const overrides = Object.entries(ref.socketOverrides ?? {}).sort(([a], [b]) => Number(a) - Number(b));
      artifact = {
        ref,
        itemHash: ref.hash,
        name: def.displayProperties?.name ?? "Artifact",
        icon: def.displayProperties?.icon,
        perks: overrides.map(([, hash]) => hash),
      };
      continue;
    }
    // A weapon is one the account holds, else one whose definition sits in a weapon bucket.
    const weapon = ref.id ? weaponMap?.get(ref.id) : undefined;
    const weaponSlot = weapon?.slot ?? WEAPON_BUCKETS[def?.inventory?.bucketTypeHash ?? 0];
    if (!piece && weaponSlot) {
      weapons.push({
        ref,
        ...(weapon ? { weapon } : {}),
        name: weapon?.name ?? def?.displayProperties?.name ?? "Unknown weapon",
        icon: weapon?.icon ?? def?.displayProperties?.icon,
        slot: weaponSlot,
        missing: !weapon,
      });
      continue;
    }
    armor.push({
      ref,
      piece,
      name: piece?.name ?? def?.displayProperties?.name ?? "Unknown item",
      icon: piece?.icon ?? def?.displayProperties?.icon,
      slot:
        piece?.slot ??
        ARMOR_BUCKETS[def?.inventory?.bucketTypeHash as keyof typeof ARMOR_BUCKETS],
      missing: !piece,
    });
  }

  const order = new Map(ARMOR_SLOTS.map((s, i) => [s, i]));
  armor.sort(
    (a, b) => (a.slot ? order.get(a.slot)! : 99) - (b.slot ? order.get(b.slot)! : 99),
  );

  weapons.sort((a, b) => WEAPON_SLOTS.indexOf(a.slot) - WEAPON_SLOTS.indexOf(b.slot));

  const missing = armor.some((a) => a.missing) || weapons.some((w) => w.missing);
  const equippable =
    armor.some((a) => !a.missing) &&
    !armor.some((a) => a.ref.id === undefined || isSyntheticClassItemId(a.ref.id));
  const actionable = equippable && !armor.some((a) => a.missing);
  return { armor, weapons, subclass, ...(artifact ? { artifact } : {}), missing, actionable, saveable: actionable && !missing, equippable };
}
