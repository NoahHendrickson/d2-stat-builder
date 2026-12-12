// Decide whether an in-game loadout slot already holds everything a saved loadout would
// write into it, delegating compilation to `compileLoadout` and diffing to `planFromLive`
// so matching follows real applies. Gear location is handled separately.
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
import { compileLoadout, snapshotProblem } from "./compile-loadout";
import { baselineEnergy } from "./energy";
import { withKnownSockets } from "./known-moves";
import { planPiecesFromArmor } from "./plan-pieces";
import { plugInfoFromManifest } from "./plug-info";
import { resolveLoadout, type ResolvedLoadout } from "./resolve";
import type { SavedLoadout } from "./types";

/** What running a set needs to do for one slot. */
export type SlotMatchKind = "exact" | "relabel-only" | "apply";

/**
 * Why a slot doesn't match its loadout, as data; the Apply dialog words it. `item` is the
 * piece or weapon's name, or "subclass" / "artifact".
 */
export type SlotDifference =
  | { kind: "problem"; reason: string }
  | { kind: "empty" }
  | { kind: "dismantled" }
  | { kind: "partial-loadout" }
  | { kind: "away"; item: string }
  | { kind: "missing"; item: string }
  | { kind: "unrecorded"; item: string }
  | { kind: "unsaved-socket"; item: string }
  | { kind: "protected-shader"; item: string }
  /** A plug the apply would change: `wanted` undefined means the loadout empties the socket. */
  | { kind: "plug"; item: string; current?: number; wanted?: number };

/** A slot's match, with what differs (empty unless "apply"). */
export interface SlotMatch {
  kind: SlotMatchKind;
  differences: SlotDifference[];
}

/** The first armor piece or weapon saved in `slot` that isn't on `characterId` right now. */
export function offCharacterItem(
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

const apply = (difference: SlotDifference): SlotMatch => ({ kind: "apply", differences: [difference] });

/**
 * Compare what `slot` currently holds in-game against what applying `saved` + `identifiers`
 * would save. Returns:
 * - `"exact"` when every specified piece, mod,
 *   subclass plug, artifact perk, cosmetic, and slot label already matches;
 * - `"relabel-only"` when all gear and plugs match and only labels differ;
 * - `"apply"` otherwise (must stage/equip, plug, and snapshot), with what differs.
 */
export function classifySlotMatch({
  slot,
  identifiers,
  saved,
  resolved,
  character,
  armory,
  pieceMap = new Map(armory.pieces.map((p) => [p.instanceId, p])),
  manifest,
}: SlotMatchInput): SlotMatch {
  if (slot.empty) return apply({ kind: "empty" });
  const pieces = resolved.armor.flatMap((a) => (a.piece ? [a.piece] : []));
  // Require all five armor slots; a partial loadout stays conservative and applies.
  if (pieces.length !== ARMOR_SLOTS.length) return apply({ kind: "partial-loadout" });

  const slotById = new Map(slot.items.map((item) => [item.itemInstanceId, item]));
  for (const piece of pieces) {
    const item = slotById.get(piece.instanceId);
    if (!item || item.itemHash !== piece.itemHash) return apply({ kind: "missing", item: piece.name });
    if (!item.plugs) return apply({ kind: "unrecorded", item: piece.name });
  }

  // Weapons specified by the loadout must all be present in the slot.
  // Armor-only loadouts (no weapons set) keep whatever weapons the slot already holds.
  for (const w of resolved.weapons) {
    if (w.weapon && slotById.get(w.weapon.instanceId)?.itemHash !== w.weapon.itemHash) return apply({ kind: "missing", item: w.weapon.name });
  }

  // Subclass & artifact owned by this character must be present in the slot with plugs.
  const subclassItem = resolved.subclass
    ? character.subclassItems.find((s) => s.itemHash === resolved.subclass!.itemHash)
    : undefined;
  if (subclassItem && (slotById.get(subclassItem.instanceId)?.itemHash !== subclassItem.itemHash ||
      (Object.keys(resolved.subclass!.socketOverrides).length && !slotById.get(subclassItem.instanceId)?.plugs))) {
    return apply({ kind: slotById.has(subclassItem.instanceId) ? "unrecorded" : "missing", item: "subclass" });
  }

  const artifactItem = resolved.artifact
    ? (character.artifacts ?? []).find((a) => a.itemHash === resolved.artifact!.itemHash)
    : undefined;
  if (artifactItem && (slotById.get(artifactItem.instanceId)?.itemHash !== artifactItem.itemHash ||
      (resolved.artifact!.perks.length && !slotById.get(artifactItem.instanceId)?.plugs))) {
    return apply({ kind: slotById.has(artifactItem.instanceId) ? "unrecorded" : "missing", item: "artifact" });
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
        return apply({ kind: "unsaved-socket", item: p.name });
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
      sockets: slotPlugsToLiveSockets(slotById.get(subclassItem.instanceId)!.plugs ?? {}),
      worn: true,
    });
  }
  if (artifactItem) {
    slotLive.set(artifactItem.instanceId, {
      sockets: slotPlugsToLiveSockets(slotById.get(artifactItem.instanceId)!.plugs ?? {}),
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
      return apply({ kind: "protected-shader", item: pieceMap.get(target.itemInstanceId)?.name ?? "armor" });
    }
  }

  const problem = snapshotProblem(saved, slotResolved, slotCharacter, compiled);
  if (problem) return apply({ kind: "problem", reason: problem });
  for (const target of compiled.targets.items) {
    if (target.kind !== "subclass") continue;
    const sockets = slotLive.get(target.itemInstanceId)?.sockets;
    for (const group of target.groups) {
      if (!group.clearUnused) continue;
      for (let i = group.start; i < group.start + group.count; i++) {
        if (!sockets?.[i]?.plugHash) return apply({ kind: "unsaved-socket", item: "subclass" });
      }
    }
  }
  const itemName = (id: string, kind: PlannedPlug["kind"]) =>
    kind === "subclass" || kind === "artifact" ? kind : (pieceMap.get(id)?.name ?? "armor");
  const diff = planFromLive(compiled.targets, (id) => slotLive.get(id), NO_PROTECTED_PLUGS);
  const differences: SlotDifference[] = diff.plugs.map((p) => ({
    kind: "plug",
    item: itemName(p.itemInstanceId, p.kind),
    ...(p.current !== undefined ? { current: p.current } : {}),
    ...(p.clear ? {} : { wanted: p.plugItemHash }),
  }));
  if (differences.length > 0) return { kind: "apply", differences };

  if (diff.overEnergy.length) return apply({ kind: "problem", reason: "Armor exceeds its energy capacity" });
  const sameLabels =
    slot.nameHash === identifiers.nameHash &&
    slot.iconHash === identifiers.iconHash &&
    slot.colorHash === identifiers.colorHash;
  return { kind: sameLabels ? "exact" : "relabel-only", differences: [] };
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
      /** Include automatic legendary replacements when reserving and moving gear. */
      gear: (ArmorPiece | LoadoutWeapon)[];
      moves?: string[];
      notes?: string[];
      differences: SlotDifference[];
    };

/**
 * Plan what running `set` will do for every assigned slot. Shared by `runActivitySet` and
 * the Apply dialog so both always agree.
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
    const compiled = compileLoadout({ saved, resolved, character, owned: armory.pieces,
      weapons: armory.weapons, fashionUnlocks: armory.fashionUnlocks, manifest });
    const unavailable = compiled.equipArmor.flatMap(piece => (piece.armorSockets ?? []).flatMap(s => {
      const hash = compiled.plan.assigned[piece.instanceId]?.[s.index];
      if (!hash) return [];
      if (hash === s.plugHash && s.disabled) return [`${piece.name} has a disabled mod in socket ${s.index}`];
      return [];
    }));
    const reason = snapshotProblem(saved, resolved, character, compiled) ?? unavailable[0];
    if (reason) return { kind: "blocked", index: assignment.index, name: saved.loadout.name, reason };
    const gear = [...compiled.equipArmor, ...compiled.equipWeapons];
    const moves = gear.filter(p => p.postmaster || p.characterId !== character.id).map(p => p.name);
    const match: SlotMatch = trustSlots
      ? classifySlotMatch({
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
    const notes: string[] = [];
    if (match.kind !== "apply") {
      for (const piece of compiled.equipArmor) {
        const plugs = slot.items.find(i => i.itemInstanceId === piece.instanceId)?.plugs;
        for (const s of piece.armorSockets ?? []) {
          if (s.kind !== "tuning" && s.kind !== "artifice") continue;
          if (compiled.plan.assigned[piece.instanceId]?.[s.index] || !plugs?.[s.index] || plugs[s.index] === s.plugHash) continue;
          notes.push(`Keeps the slot’s ${piece.name} ${s.kind}, which differs from the current piece`);
        }
      }
      if (slot.items.some(item => !item.itemHash)) notes.push("An optional item in this slot is no longer available");
    }
    return { ...match, gear, ...(moves.length ? { moves } : {}), ...(notes.length ? { notes } : {}), index: assignment.index, slot, saved, identifiers, resolved };
  });
}
