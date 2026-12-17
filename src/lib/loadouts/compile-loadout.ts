// Single canonical loadout compiler shared by applying, slot matching, and slot ordering:
// resolves equips, armor mods, subclass groups, artifact perks, fashion targets, and
// energy costs in one place so all three callers never drift.
// Pure — runtime imports stay relative so the module runs under vitest.
import { SINGLE_APPLY, type ApplyPolicy, type Problem } from "./apply-policy";
import { FRAGMENT_SOCKET_COUNT } from "../dim/subclasses";
import { ARMOR_SLOTS } from "../armory/stats";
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
  socketInactive,
  type ApplyTargets,
  type ItemTarget,
  type LiveItem,
} from "./apply-targets";
import { planArtifactApply, type ArtifactApplyPlan } from "./artifact-apply";
import { planExoticSwap, planWeaponSwap } from "./exotic-swap";
import { withSlotFashion, type ModsByBucket } from "./fashion";
import { planFashionApply } from "./fashion-apply";
import { planPiecesFromArmor } from "./plan-pieces";
import { plugInfoFromManifest } from "./plug-info";
import type { ResolvedLoadout } from "./resolve";
import { buildSubclassPlugGroups } from "./subclass";
import type { SavedLoadout } from "./types";

export interface CompiledLoadout {
  problem?: string;
  /** The armor to equip: the loadout's live pieces, after any legendary that makes way for its exotic. */
  equipArmor: readonly ArmorPiece[];
  /** The same for weapons. */
  equipWeapons: readonly LoadoutWeapon[];
  subclassItem: SubclassItem | undefined;
  artifactPlan: ArtifactApplyPlan | undefined;
  items: EquipItemState[];
  plan: ApplyPlan;
  targets: ApplyTargets;
  /** Armor, weapon, subclass and artifact instance ids the loadout wears. */
  gearIds: Set<string>;
}

/**
 * The loadout's mods and fashion without what it saved for armor that's gone, so neither
 * ends up on other armor. Mods with no saved placement all stay.
 */
function parametersWithoutMissing(
  { loadout, modPlacement }: SavedLoadout,
  armor: ResolvedLoadout["armor"],
): { mods: number[]; modsByBucket: ModsByBucket | undefined } {
  const mods = [...loadout.parameters.mods];
  let modsByBucket = loadout.parameters.modsByBucket;
  for (const { missing, ref, slot } of armor) {
    if (!missing) continue;
    if (slot) modsByBucket = withSlotFashion(modsByBucket, slot, undefined);
    for (const hash of Object.values((ref.id && modPlacement?.[ref.id]) || {})) {
      const i = mods.indexOf(hash);
      if (i >= 0) mods.splice(i, 1);
    }
  }
  return { mods, modsByBucket };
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
  policy = SINGLE_APPLY,
}: {
  saved: SavedLoadout;
  resolved: ResolvedLoadout;
  character: ArmoryCharacter;
  owned: readonly ArmorPiece[];
  weapons?: readonly LoadoutWeapon[];
  fashionUnlocks?: ReadonlySet<number>;
  manifest: Manifest;
  policy?: ApplyPolicy;
}): CompiledLoadout {
  const pieces = resolved.armor.flatMap((a) => (a.piece ? [a.piece] : []));
  const { mods, modsByBucket } = parametersWithoutMissing(saved, resolved.armor);
  // Armor that has left the account is skipped (and reported), so its slot keeps what's
  // worn, unless that's an exotic standing in the way of the loadout's own.
  const armorSwap = planExoticSwap(
    pieces,
    owned.filter((p) => p.classType === character.classType),
    character.id,
  );
  const gearIds = new Set<string>(pieces.map((p) => p.instanceId));

  // Weapons are optional, and one that has left the account is skipped (and reported)
  // rather than holding back the armor. A legendary goes on first when the loadout's
  // exotic would otherwise collide with the one already equipped.
  const liveWeapons = resolved.weapons.flatMap((w) => (w.weapon ? [w.weapon] : []));
  for (const w of liveWeapons) gearIds.add(w.instanceId);
  const weaponSwap = planWeaponSwap(liveWeapons, ownedWeapons, character);
  const items: EquipItemState[] = [...armorSwap.equip, ...weaponSwap.equip].map(equipItemRef);

  // Subclass: equip the loadout's subclass item if it isn't already, and plan fragments.
  const subclassItem = resolved.subclass
    ? character.subclassItems.find((s) => s.itemHash === resolved.subclass!.itemHash)
    : undefined;
  if (subclassItem) {
    gearIds.add(subclassItem.instanceId);
    if (policy.reequipWorn || !subclassItem.equipped) {
      items.push({
        itemInstanceId: subclassItem.instanceId,
        itemHash: subclassItem.itemHash,
        location: subclassItem.equipped ? "equipped" : "inventory",
        characterId: character.id,
      });
    }
  }

  const { plan, artifactPlan, targets } = planSocketTargets(saved, resolved, character, pieces, manifest, mods);
  if (artifactPlan?.item) gearIds.add(artifactPlan.item.instanceId);
  if (artifactPlan?.equip) items.push(artifactPlan.equip);
  else if (policy.reequipWorn && artifactPlan?.item) {
    items.push({ itemInstanceId: artifactPlan.item.instanceId, itemHash: artifactPlan.item.itemHash,
      location: "equipped", characterId: character.id });
  }

  for (const item of [...resolved.armor, ...resolved.weapons]) {
    if (item.missing) plan.skipped.push(`${item.name} is no longer in your inventory`);
  }
  for (const { blocked } of [armorSwap, weaponSwap]) if (blocked) plan.skipped.push(blocked);

  // Fashion goes last: it changes no stats, so if time runs short it's what gets cut.
  const fashion = planFashionApply({
    modsByBucket,
    loadoutPieces: armorSwap.equip,
    owned,
    characterId: character.id,
    manifest,
    unlocks: fashionUnlocks,
  });
  targets.items.push(...fashion.targets);
  plan.skipped.push(...fashion.skipped);

  const compiled: CompiledLoadout = {
    equipArmor: armorSwap.equip,
    equipWeapons: weaponSwap.equip,
    subclassItem,
    artifactPlan,
    items,
    plan,
    targets,
    gearIds,
  };
  if (policy.verify) compiled.problem = snapshotProblem(saved, resolved, character, compiled);
  if (policy.guardCosmetics && modsByBucket && !compiled.problem) {
    const sockets = fashion.targets.flatMap(t => t.sockets);
    if (sockets.some(s => s.protect !== undefined)) compiled.problem = "Changing the shader would lose one you cannot put back";
    else if (fashion.skipped.length) compiled.problem = fashion.skipped[0];
    // Only snapshots require every stored pick, including hashes the fashion reader couldn't classify.
    else if (sockets.length !== Object.values(modsByBucket).flat().length) compiled.problem = "Cannot identify a saved ornament or shader";
  }
  if (policy.verify) compiled.problem ??= plan.skipped[0];
  return compiled;
}

/** Refit movable sockets without choosing gear again or changing live shader protection. */
export function planSocketTargets(
  saved: SavedLoadout, resolved: ResolvedLoadout, character: ArmoryCharacter,
  pieces: ArmorPiece[], manifest: Manifest, mods = saved.loadout.parameters.mods,
) {
  const subclassItem = character.subclassItems.find(s => s.itemHash === resolved.subclass?.itemHash);
  // Artifact: the character's copy goes on (if it isn't already), then its perks move.
  const nameOf = (hash: number | undefined) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? "Perk";
  const artifactPlan = resolved.artifact
    ? planArtifactApply(resolved.artifact, character.artifacts ?? [], character.id, manifest, nameOf)
    : undefined;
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
    modHashes: mods,
    plugInfo,
    placements: saved.modPlacement,
    subclass:
      subclassItem && resolved.subclass?.subclass
        ? { instanceId: subclassItem.instanceId, groups }
        : undefined,
  });
  if (resolved.subclass && !subclassItem) plan.skipped.push("Subclass is not available on this character");
  if (artifactPlan) plan.skipped.push(...artifactPlan.skipped);
  // What each item's sockets should end with; the server diffs these against live sockets.
  const armor = armorTargets(planPieces, plan);
  const targetItems: ItemTarget[] = [...armor];
  if (subclassItem && resolved.subclass?.subclass && groups.length > 0) {
    targetItems.push({ kind: "subclass", itemInstanceId: subclassItem.instanceId, groups });
  }
  const artifact = artifactTarget(artifactPlan);
  if (artifact) targetItems.push(artifact);
  return { plan, artifactPlan, targets: { items: targetItems, costs: plugCosts(planPieces, armor, plugInfo) } };
}

/** The saved hash can be correct even when the installed mod grants no benefit. */
export function disabledModWarnings(
  { equipArmor, plan }: CompiledLoadout, manifest: Manifest, live?: Record<string, LiveItem>,
): string[] {
  const warnings: string[] = [];
  for (const piece of equipArmor) {
    for (const [position, socket] of (piece.armorSockets ?? []).entries()) {
      const latest = live?.[piece.instanceId]?.sockets[socket.index];
      const hash = latest?.plugHash ?? socket.plugHash;
      const disabled = latest ? socketInactive(latest) : socket.disabled;
      if (!disabled || !hash || hash === socket.emptyPlugHash || plan.assigned[piece.instanceId]?.[socket.index] !== hash) continue;
      const name = manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name || `Mod #${hash}`;
      warnings.push(`${piece.name} mod slot ${position + 1} already holds ${name}, but its effect may be inactive.`);
    }
  }
  return warnings;
}

/** Partial Equip can be useful. A set must never save a partial compilation. */
function snapshotProblem(
  saved: SavedLoadout, resolved: ResolvedLoadout, character: ArmoryCharacter,
  { plan, targets, equipArmor, equipWeapons }: CompiledLoadout,
): Problem {
  if (saved.loadout.classType !== character.classType) return "Wrong character class";
  const pieces = resolved.armor.flatMap(a => a.piece ?? []);
  if (pieces.length !== ARMOR_SLOTS.length || !ARMOR_SLOTS.every(slot => pieces.some(p => p.slot === slot))) {
    return "Choose all five armor pieces first";
  }
  if (pieces.some(p => p.classType !== character.classType)) return "Armor belongs to another class";
  if (resolved.missing) return "A required item is missing";
  if (new Set(resolved.weapons.map(w => w.slot)).size !== resolved.weapons.length ||
      [equipArmor, equipWeapons].some(group => group.filter(p => p.isExotic).length > 1)) {
    return "Conflicting weapons or exotics";
  }
  for (const item of [...equipArmor, ...equipWeapons]) {
    if (item.classType !== undefined && item.classType !== character.classType) return `${item.name} belongs to another class`;
    if ("transferable" in item && item.transferable === false && item.characterId !== character.id && !item.postmaster) return `${item.name} cannot transfer`;
  }
  // Set staging can replace a worn weapon on its owner. Never change their armor.
  for (const piece of equipArmor) {
    if (piece.location === "equipped" && piece.characterId !== character.id) return `${piece.name} is equipped on another character`;
  }
  for (const { ref, name } of [...resolved.armor, ...resolved.weapons]) {
    if (Object.keys(ref.socketOverrides ?? {}).length) return `${name} has unsupported socket overrides`;
  }
  for (const piece of pieces) {
    if (piece.unreadableModSockets?.length) return `Cannot read a mod socket on ${piece.name}`;
    if (!piece.armorSockets?.length || !piece.energy) return `Missing socket or energy data for ${piece.name}`;
  }
  for (const [id, pins] of Object.entries(saved.modPlacement ?? {})) {
    for (const [index, hash] of Object.entries(pins)) {
      if (saved.loadout.parameters.mods.includes(hash) && plan.assigned[id]?.[Number(index)] !== hash) {
        return `${pieces.find(p => p.instanceId === id)?.name ?? "Missing piece"} cannot fit pinned mod #${hash} in socket ${index}`;
      }
    }
  }
  if (resolved.subclass) {
    const groups = targets.items.find(t => t.kind === "subclass")?.groups ?? [];
    for (const [index, hash] of Object.entries(resolved.subclass.socketOverrides)) {
      if (!groups.some(g => Number(index) >= g.start && Number(index) < g.start + (g.kind === "fragment" ? FRAGMENT_SOCKET_COUNT : g.count)
        && (g.emptyHash === hash || g.desired.includes(hash)))) return "Unsupported subclass selection";
    }
    if (groups.some(g => new Set(g.desired).size !== g.desired.length)) return "Duplicate subclass selection";
  }
}
