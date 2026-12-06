// Single canonical loadout compiler shared by applying, slot matching, and slot ordering:
// resolves equips, armor mods, subclass groups, artifact perks, fashion targets, and
// energy costs in one place so all three callers never drift.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { SubclassItem } from "../armory/equipped-subclass";
import type { ArmoryCharacter } from "../armory/fetch";
import type { ArmorPiece } from "../armory/normalize";
import type { LoadoutWeapon } from "../armory/weapons";
import { equipItemRef } from "../bungie/equip-client";
import type { EquipItemState } from "../bungie/equip-plan";
import type { Manifest } from "../manifest/load";
import { planLoadoutPlugs, type ApplyPlan } from "./apply-plan";
import {
  armorTargets,
  artifactTarget,
  plugCosts,
  type ApplyTargets,
  type ItemTarget,
} from "./apply-targets";
import { planArtifactApply, type ArtifactApplyPlan } from "./artifact-apply";
import { planFashionApply } from "./fashion-apply";
import { planPiecesFromArmor } from "./plan-pieces";
import { plugInfoFromManifest } from "./plug-info";
import type { ResolvedLoadout } from "./resolve";
import { buildSubclassPlugGroups } from "./subclass";
import type { SavedLoadout } from "./types";
import { planExoticWeaponSwap } from "./weapons";

export interface CompiledLoadout {
  pieces: ArmorPiece[];
  equipWeapons: LoadoutWeapon[];
  exoticSwap: ReturnType<typeof planExoticWeaponSwap>;
  subclassItem: SubclassItem | undefined;
  artifactPlan: ArtifactApplyPlan | undefined;
  items: EquipItemState[];
  plan: ApplyPlan;
  targets: ApplyTargets;
  /** Armor, weapon, subclass and artifact instance ids the loadout wears. */
  gearIds: Set<string>;
}

/**
 * Compile `saved` + `resolved` against `character` and `owned` gear into the exact equip
 * items, plug plan, and `ApplyTargets` sent to `/api/bungie/apply-loadout`.
 */
export function compileLoadout({
  saved,
  resolved,
  character,
  owned,
  weapons: ownedWeapons = [],
  fashionUnlocks,
  manifest,
}: {
  saved: SavedLoadout;
  resolved: ResolvedLoadout;
  character: ArmoryCharacter;
  owned: readonly ArmorPiece[];
  weapons?: readonly LoadoutWeapon[];
  fashionUnlocks?: ReadonlySet<number>;
  manifest: Manifest;
}): CompiledLoadout {
  const pieces = resolved.armor.flatMap((a) => (a.piece ? [a.piece] : []));
  const items: EquipItemState[] = pieces.map(equipItemRef);
  const gearIds = new Set<string>(pieces.map((p) => p.instanceId));

  // Weapons are optional, and one that has left the account is skipped (and reported)
  // rather than holding back the armor. A legendary goes on first when the loadout's
  // exotic would otherwise collide with the one already equipped.
  const liveWeapons = resolved.weapons.flatMap((w) => (w.weapon ? [w.weapon] : []));
  for (const w of liveWeapons) gearIds.add(w.instanceId);
  const exoticSwap = planExoticWeaponSwap(liveWeapons, ownedWeapons, character.id);
  const equipWeapons = exoticSwap.swap ? [exoticSwap.swap, ...liveWeapons] : liveWeapons;
  for (const w of equipWeapons) {
    items.push({
      itemInstanceId: w.instanceId,
      itemHash: w.itemHash,
      location: w.location,
      characterId: w.characterId,
      isExotic: w.isExotic,
      slot: w.slot,
      ...(w.postmaster ? { postmaster: true } : {}),
    });
  }

  // Subclass: equip the loadout's subclass item if it isn't already, and plan fragments.
  const subclassItem = resolved.subclass
    ? character.subclassItems.find((s) => s.itemHash === resolved.subclass!.itemHash)
    : undefined;
  if (subclassItem) {
    gearIds.add(subclassItem.instanceId);
    if (!subclassItem.equipped) {
      items.push({
        itemInstanceId: subclassItem.instanceId,
        itemHash: subclassItem.itemHash,
        location: "inventory",
        characterId: character.id,
      });
    }
  }

  // Artifact: the character's copy goes on (if it isn't already), then its perks move.
  const nameOf = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? "Perk";
  const artifactPlan = resolved.artifact
    ? planArtifactApply(resolved.artifact, character.artifacts ?? [], character.id, manifest, nameOf)
    : undefined;
  if (artifactPlan?.item) gearIds.add(artifactPlan.item.instanceId);
  if (artifactPlan?.equip) items.push(artifactPlan.equip);

  const groups =
    subclassItem && resolved.subclass?.subclass
      ? buildSubclassPlugGroups(
          manifest,
          character.classType,
          resolved.subclass.subclass,
          subclassItem.itemHash,
          resolved.subclass.socketOverrides,
          subclassItem,
        )
      : [];

  const planPieces = planPiecesFromArmor(pieces, manifest);
  const plugInfo = plugInfoFromManifest(manifest);
  const plan = planLoadoutPlugs({
    pieces: planPieces,
    modHashes: saved.loadout.parameters.mods,
    plugInfo,
    placements: saved.modPlacement,
    subclass:
      subclassItem && resolved.subclass?.subclass
        ? { instanceId: subclassItem.instanceId, groups }
        : undefined,
  });
  if (resolved.subclass && !subclassItem) plan.skipped.push("Subclass is not available on this character");
  for (const w of resolved.weapons) {
    if (w.missing) plan.skipped.push(`${w.name} is no longer in your inventory`);
  }
  if (exoticSwap.blocked) plan.skipped.push(exoticSwap.blocked);
  if (artifactPlan) plan.skipped.push(...artifactPlan.skipped);

  // What each item's sockets should end with; the server diffs these against live sockets.
  const armor = armorTargets(planPieces, plan);
  const targetItems: ItemTarget[] = [...armor];
  if (subclassItem && resolved.subclass?.subclass && groups.length > 0) {
    targetItems.push({ kind: "subclass", itemInstanceId: subclassItem.instanceId, groups });
  }
  const artifact = artifactTarget(artifactPlan);
  if (artifact) targetItems.push(artifact);
  // Fashion goes last: it changes no stats, so if time runs short it's what gets cut.
  const fashion = planFashionApply({
    modsByBucket: saved.loadout.parameters.modsByBucket,
    loadoutPieces: pieces,
    owned,
    characterId: character.id,
    manifest,
    unlocks: fashionUnlocks,
  });
  targetItems.push(...fashion.targets);
  plan.skipped.push(...fashion.skipped);
  const targets: ApplyTargets = { items: targetItems, costs: plugCosts(planPieces, armor, plugInfo) };

  return {
    pieces,
    equipWeapons,
    exoticSwap,
    subclassItem,
    artifactPlan,
    items,
    plan,
    targets,
    gearIds,
  };
}
