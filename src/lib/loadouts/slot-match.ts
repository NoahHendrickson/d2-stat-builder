// Decide whether an in-game loadout slot already holds everything a saved loadout would
// write into it, delegating compilation to `compileLoadout` and diffing to `planFromLive`
// so matching can never drift from real applies. Anything ambiguous (empty slot,
// dismantled item, off-character gear, partial armor, unset armor mod socket, protected
// shader) falls back to "apply" so a slot is never skipped with wrong gear or mods. Each
// "apply" says why, for the Check dialog.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { Armory, ArmoryCharacter } from "../armory/fetch";
import type { ArmorPiece } from "../armory/normalize";
import { ARMOR_SLOTS } from "../armory/stats";
import type { LoadoutWeapon } from "../armory/weapons";
import {
  slotLabelsInSet,
  type InGameLoadoutSlot,
  type InGameLoadoutsResponse,
  type SlotIdentifiers,
} from "../bungie/ingame-loadouts";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import {
  NO_PROTECTED_PLUGS,
  planFromLive,
  type LiveItem,
  type LiveSocket,
  type PlannedPlug,
} from "./apply-targets";
import { compileLoadout } from "./compile-loadout";
import { baselineEnergy } from "./energy";
import { withKnownSockets } from "./known-moves";
import { planPiecesFromArmor } from "./plan-pieces";
import { plugInfoFromManifest } from "./plug-info";
import { resolveLoadout, type ResolvedLoadout } from "./resolve";
import type { SavedLoadout } from "./types";

/** What running a set needs to do for one slot. */
export type SlotMatchKind = "exact" | "relabel-only" | "apply";

/** A slot's match, with what differs (empty for "exact"), in words for the Check dialog. */
export interface SlotMatch {
  kind: SlotMatchKind;
  differences: string[];
}

/** The first armor piece or weapon saved in `slot` that isn't on `characterId` right now. */
function offCharacterItem(
  slot: InGameLoadoutSlot,
  characterId: string,
  pieceMap: ReadonlyMap<string, ArmorPiece>,
  weaponMap: ReadonlyMap<string, LoadoutWeapon>,
): ArmorPiece | LoadoutWeapon | undefined {
  for (const item of slot.items) {
    const gear = pieceMap.get(item.itemInstanceId) ?? weaponMap.get(item.itemInstanceId);
    if (!gear) continue; // Subclass or artifact — always lives on the character.
    const onChar =
      (gear.location === "equipped" || gear.location === "inventory") &&
      gear.characterId === characterId &&
      !gear.postmaster;
    if (!onChar) return gear;
  }
  return undefined;
}

/** Whether every armor piece and weapon saved in `slot` is currently on `characterId`. */
export function allSlotItemsOnCharacter(
  slot: InGameLoadoutSlot,
  characterId: string,
  pieceMap: ReadonlyMap<string, ArmorPiece>,
  weaponMap: ReadonlyMap<string, LoadoutWeapon>,
): boolean {
  return offCharacterItem(slot, characterId, pieceMap, weaponMap) === undefined;
}

/** Build a `LiveSocket[]` array from a slot item's sparse `index → plugHash` plug record. */
function slotPlugsToLiveSockets(plugs: Readonly<Record<number, number>>): LiveSocket[] {
  const keys = Object.keys(plugs).map(Number);
  if (keys.length === 0) return [];
  const max = Math.max(...keys);
  return Array.from({ length: max + 1 }, (_, i) =>
    plugs[i] !== undefined ? { plugHash: plugs[i], isVisible: true, isEnabled: true } : {},
  );
}

export interface SlotMatchInput {
  slot: InGameLoadoutSlot;
  identifiers: SlotIdentifiers;
  saved: SavedLoadout;
  resolved: ResolvedLoadout;
  character: ArmoryCharacter;
  armory: Armory;
  pieceMap?: ReadonlyMap<string, ArmorPiece>;
  weaponMap?: ReadonlyMap<string, LoadoutWeapon>;
  manifest: Manifest;
}

const apply = (...differences: string[]): SlotMatch => ({ kind: "apply", differences });

/**
 * Compare what `slot` currently holds in-game against what applying `saved` + `identifiers`
 * would save. Returns:
 * - `"exact"` when every piece is on this character and every specified piece, mod,
 *   subclass plug, artifact perk, cosmetic, and slot label already matches;
 * - `"relabel-only"` when all gear and plugs match on this character and only labels differ;
 * - `"apply"` otherwise (must stage/equip, plug, and snapshot), with what differs.
 */
export function explainSlotMatch({
  slot,
  identifiers,
  saved,
  resolved,
  character,
  armory,
  pieceMap = new Map(armory.pieces.map((p) => [p.instanceId, p])),
  weaponMap = new Map((armory.weapons ?? []).map((w) => [w.instanceId, w])),
  manifest,
}: SlotMatchInput): SlotMatch {
  if (slot.empty) return apply("The slot is empty");
  // A dismantled item in the slot must not be kept as a match.
  if (slot.items.some((item) => item.itemHash === undefined)) {
    return apply("The slot holds an item that's no longer in your inventory");
  }
  // Gear in the vault or on another character can't be equipped by EquipLoadout and
  // shouldn't be skipped as "already up to date".
  const away = offCharacterItem(slot, character.id, pieceMap, weaponMap);
  if (away) return apply(`${away.name} isn't on this character`);

  const pieces = resolved.armor.flatMap((a) => (a.piece ? [a.piece] : []));
  // Require all five armor slots; a partial loadout stays conservative and applies.
  if (pieces.length !== ARMOR_SLOTS.length) return apply("The loadout doesn't set all five armor pieces");

  const slotById = new Map(slot.items.map((item) => [item.itemInstanceId, item]));
  for (const piece of pieces) {
    const item = slotById.get(piece.instanceId);
    if (!item) return apply(`${piece.name} isn't in the slot`);
    if (!item.plugs) return apply(`The slot doesn't record ${piece.name}'s mods`);
  }

  // Weapons specified by the loadout must all be present in the slot.
  // Armor-only loadouts (no weapons set) keep whatever weapons the slot already holds.
  for (const w of resolved.weapons) {
    if (w.weapon && !slotById.has(w.weapon.instanceId)) return apply(`${w.weapon.name} isn't in the slot`);
  }

  // Subclass & artifact owned by this character must be present in the slot with plugs.
  const subclassItem = resolved.subclass
    ? character.subclassItems.find((s) => s.itemHash === resolved.subclass!.itemHash)
    : undefined;
  if (subclassItem && !slotById.get(subclassItem.instanceId)?.plugs) {
    return apply("The subclass in the slot is a different one");
  }

  const artifactItem = resolved.artifact
    ? (character.artifacts ?? []).find((a) => a.itemHash === resolved.artifact!.itemHash)
    : undefined;
  if (artifactItem && !slotById.get(artifactItem.instanceId)?.plugs) {
    return apply("The artifact in the slot is a different one");
  }

  // Verify every managed general/other armor mod socket is explicitly stored in the slot
  // (not UNSET_PLUG_HASH), and build LiveItems populated with the slot's plugs + energy.
  const plugInfo = plugInfoFromManifest(manifest);
  const cost = (hash: number | undefined) => (hash === undefined ? 0 : (plugInfo(hash)?.cost ?? 0));
  const livePlanPieces = planPiecesFromArmor(pieces, manifest);
  const slotLive = new Map<string, LiveItem>();
  for (const p of livePlanPieces) {
    const slotPlugs = slotById.get(p.instanceId)!.plugs!;
    for (const s of p.sockets) {
      if ((s.kind === "general" || s.kind === "other") && slotPlugs[s.index] === undefined) {
        return apply(`${p.name}: a mod socket isn't saved in the slot`);
      }
    }
    const baseUsed = baselineEnergy(
      p.energy,
      p.sockets.map((s) => s.current),
      cost,
    );
    const slotUsed = p.sockets.reduce((sum, s) => sum + cost(slotPlugs[s.index]), baseUsed);
    slotLive.set(p.instanceId, {
      sockets: slotPlugsToLiveSockets(slotPlugs),
      worn: true,
      ...(p.energy ? { energy: { capacity: p.energy.capacity, used: slotUsed } } : {}),
    });
  }
  if (subclassItem) {
    slotLive.set(subclassItem.instanceId, {
      sockets: slotPlugsToLiveSockets(slotById.get(subclassItem.instanceId)!.plugs!),
      worn: true,
    });
  }
  if (artifactItem) {
    slotLive.set(artifactItem.instanceId, {
      sockets: slotPlugsToLiveSockets(slotById.get(artifactItem.instanceId)!.plugs!),
      worn: true,
    });
  }

  // Overlay the slot's plugs onto a shallow armory view so `compileLoadout` places mods
  // preferring sockets that already hold them, while keeping LIVE `cosmeticSockets` so
  // unrecoverable-shader protection (`protect`) is judged on the live armor piece.
  const overlaid = withKnownSockets(armory, slotLive, manifest);
  const slotArmory: Armory = {
    ...overlaid,
    pieces: overlaid.pieces.map((p) => {
      const live = pieceMap.get(p.instanceId);
      return live?.cosmeticSockets ? { ...p, cosmeticSockets: live.cosmeticSockets } : p;
    }),
  };
  const slotCharacter = slotArmory.characters.find((c) => c.id === character.id) ?? character;
  const slotPieceMap = new Map(slotArmory.pieces.map((p) => [p.instanceId, p]));
  const slotResolved: ResolvedLoadout = {
    ...resolved,
    armor: resolved.armor.map((a) =>
      a.piece ? { ...a, piece: slotPieceMap.get(a.piece.instanceId) ?? a.piece } : a,
    ),
  };
  const compiled = compileLoadout({
    saved,
    resolved: slotResolved,
    character: slotCharacter,
    owned: slotArmory.pieces,
    weapons: slotArmory.weapons ?? [],
    fashionUnlocks: slotArmory.fashionUnlocks,
    manifest,
  });

  // Unrecoverable-shader protection must be judged against live sockets on the server.
  for (const target of compiled.targets.items) {
    if (target.kind === "cosmetic" && target.sockets.some((s) => s.protect !== undefined)) {
      const name = pieceMap.get(target.itemInstanceId)?.name ?? "A piece";
      return apply(`${name} wears a shader that couldn't be put back`);
    }
  }

  const plugName = (hash: number | undefined) =>
    hash === undefined
      ? "nothing"
      : (manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? `#${hash}`);
  const itemName = (id: string, kind: PlannedPlug["kind"]) =>
    kind === "subclass" ? "Subclass" : kind === "artifact" ? "Artifact" : (pieceMap.get(id)?.name ?? "Armor");

  const differences: string[] = [];
  const diff = planFromLive(compiled.targets, (id) => slotLive.get(id), NO_PROTECTED_PLUGS);
  for (const p of diff.plugs) {
    differences.push(
      p.clear
        ? `${itemName(p.itemInstanceId, p.kind)}: the slot has ${plugName(p.current)}, the loadout leaves it empty`
        : `${itemName(p.itemInstanceId, p.kind)}: the slot has ${plugName(p.current)}, the loadout has ${plugName(p.plugItemHash)}`,
    );
  }

  if (differences.length > 0) return { kind: "apply", differences };

  const sameLabels =
    slot.nameHash === identifiers.nameHash &&
    slot.iconHash === identifiers.iconHash &&
    slot.colorHash === identifiers.colorHash;
  return sameLabels
    ? { kind: "exact", differences: [] }
    : { kind: "relabel-only", differences: ["Name, icon or colour"] };
}

/** `explainSlotMatch`'s verdict alone. */
export function classifySlotMatch(input: SlotMatchInput): SlotMatchKind {
  return explainSlotMatch(input).kind;
}

export type SetSlotPlan =
  | { kind: "blocked"; index: number; name?: string; reason: string }
  | {
      kind: SlotMatchKind;
      index: number;
      slot: InGameLoadoutSlot;
      saved: SavedLoadout;
      identifiers: SlotIdentifiers;
      resolved: ResolvedLoadout;
      /** What differs from the loadout; empty when the slot wasn't compared (`trustSlots` off). */
      differences: string[];
    };

/**
 * Plan what running `set` will do for every assigned slot. Shared by `runActivitySet` and
 * the Check dialog so both always agree.
 */
export function planSetSlots({
  set,
  loadouts,
  inGame,
  armory,
  character,
  manifest,
  trustSlots,
}: {
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  inGame: InGameLoadoutsResponse;
  armory: Armory;
  character: ArmoryCharacter;
  manifest: Manifest;
  trustSlots: boolean;
}): SetSlotPlan[] {
  const pieceMap = new Map(armory.pieces.map((p) => [p.instanceId, p]));
  const weaponMap = new Map((armory.weapons ?? []).map((w) => [w.instanceId, w]));
  return set.slots.map((assignment): SetSlotPlan => {
    const saved = loadouts.find((l) => l.id === assignment.loadoutId);
    if (!saved) {
      return { kind: "blocked", index: assignment.index, reason: "its loadout was deleted" };
    }
    const slot = inGame.slots.find((s) => s.index === assignment.index);
    const identifiers = slot && slotLabelsInSet(slot, assignment.labels, inGame.identifiers);
    if (!slot || !identifiers) {
      return {
        kind: "blocked",
        index: assignment.index,
        name: saved.loadout.name,
        reason: "the slot isn't unlocked on this character",
      };
    }
    const resolved = resolveLoadout(saved.loadout, pieceMap, manifest, weaponMap);
    if (!resolved.actionable) {
      return {
        kind: "blocked",
        index: assignment.index,
        name: saved.loadout.name,
        reason: `${saved.loadout.name} has armor that isn't in your inventory`,
      };
    }
    const match: SlotMatch = trustSlots
      ? explainSlotMatch({
          slot,
          identifiers,
          saved,
          resolved,
          character,
          armory,
          pieceMap,
          weaponMap,
          manifest,
        })
      : { kind: "apply", differences: [] };
    return { ...match, index: assignment.index, slot, saved, identifiers, resolved };
  });
}
