// Where a run of applies has put gear and what plugs it left in their sockets. Bungie's
// profile can lag several seconds behind a move, and a loadout planned from an old profile
// asks to move a piece from where it used to be, which Bungie refuses, or places mods in
// sockets the previous slot just changed. A run is the only thing mutating gear while it
// goes, so what it did is more reliable than a lagging profile.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { Landing } from "../inventory/moves";
import type { Manifest } from "../manifest/load";
import { energyWithSockets } from "./energy";
import { artifactPerksFrom } from "../armory/artifact-items";
import { subclassSocketsFrom } from "../armory/equipped-subclass";
import type { Armory } from "../armory/fetch";
import type { ArmorLocation } from "../armory/normalize";
import type { ItemResult } from "../bungie/equip-server";
import type { ApplyTargets, LiveItem, LiveSocket } from "./apply-targets";

export interface GearSpot {
  location: ArmorLocation;
  characterId?: string;
}

export function spotFor(to: { kind: "vault" } | { kind: "character"; characterId: string; equipped?: false }): NonNullable<ItemResult["landed"]>;
export function spotFor(to: Landing): GearSpot;
export function spotFor(to: Landing): GearSpot {
  if (to.kind === "vault") return { location: "vault" } as const;
  return { location: to.equipped ? "equipped" : "inventory", characterId: to.characterId } as const;
}

/** Instance id → where the run left it. */
export type KnownSpots = ReadonlyMap<string, GearSpot>;

/**
 * Instance id → live sockets and energy after the run last read or modified it. Confirmed
 * entries go to the apply route as `known` (`knownFor`), which it plans from instead of GetItem.
 */
export type KnownSockets = ReadonlyMap<string, LiveItem>;

/** `known`, plus everything one apply onto `characterId` moved. */
export function spotsAfterApply(
  known: KnownSpots,
  armory: Armory,
  results: readonly Pick<ItemResult, "itemInstanceId" | "ok" | "vaulted" | "staged" | "landed">[],
  characterId: string,
): KnownSpots {
  const next = new Map(known);
  const gear = [...armory.pieces, ...(armory.weapons ?? [])];
  const char = armory.characters.find((c) => c.id === characterId);
  const exclusiveGroups = [
    char?.subclassItems.map((s) => s.instanceId) ?? [],
    char?.artifacts?.map((a) => a.instanceId) ?? [],
  ];
  const spotOf = (item: (typeof gear)[number]): GearSpot => next.get(item.instanceId) ?? item;

  for (const result of results) {
    for (const id of result.vaulted ?? []) next.set(id, { location: "vault" });
    const id = result.itemInstanceId;
    if (!result.ok) {
      if (result.landed) next.set(id, result.landed);
      // It made it onto the character before the equip failed.
      const item = result.staged && gear.find((g) => g.instanceId === id);
      if (item && spotOf(item).characterId !== characterId) {
        next.set(id, { location: "inventory", characterId });
      }
      continue;
    }
    const group = exclusiveGroups.find((ids) => ids.includes(id));
    if (group) {
      for (const other of group) next.delete(other);
      next.set(id, { location: "equipped", characterId });
      continue;
    }
    const item = gear.find((g) => g.instanceId === id);
    if (!item) continue;
    // Whatever it replaced comes off into the character's inventory.
    for (const other of gear) {
      const spot = spotOf(other);
      if (
        other.instanceId !== id &&
        other.slot === item.slot &&
        spot.location === "equipped" &&
        spot.characterId === characterId
      ) {
        next.set(other.instanceId, { location: "inventory", characterId });
      }
    }
    next.set(id, { location: "equipped", characterId });
  }
  return next;
}

/** `known`, plus every targeted item's post-apply live sockets and energy. */
export function socketsAfterApply(
  known: KnownSockets,
  items: Readonly<Record<string, LiveItem>> | undefined,
): KnownSockets {
  if (!items) return known;
  const entries = Object.entries(items);
  if (entries.length === 0) return known;
  const next = new Map(known);
  for (const [id, item] of entries) next.set(id, item);
  return next;
}

/** Only the states Bungie's own insert answers confirmed (see `LiveItem.confirmed`). */
export function confirmedSockets(known: KnownSockets): KnownSockets {
  return new Map([...known].filter(([, item]) => item.confirmed));
}

/** The confirmed states for the items `targets` names, as the apply request's `known`. */
export function knownFor(
  known: KnownSockets | undefined,
  targets: Pick<ApplyTargets, "items">,
): Record<string, LiveItem> | undefined {
  if (!known) return undefined;
  const confirmed = confirmedSockets(known);
  const out: Record<string, LiveItem> = {};
  for (const { itemInstanceId: id } of targets.items) {
    const item = confirmed.get(id);
    if (item) out[id] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function markEquipped<T extends { instanceId: string; equipped: boolean }>(
  items: T[] | undefined,
  known: KnownSpots,
): T[] | undefined {
  if (!items) return items;
  const equipped = items.find((item) => known.get(item.instanceId)?.location === "equipped");
  if (!equipped) return items;
  return items.map((item) => ({ ...item, equipped: item.instanceId === equipped.instanceId }));
}

/** `armory` with every piece the run has moved shown where the run left it. */
export function withKnownSpots(armory: Armory, known: KnownSpots): Armory {
  const placed = <T extends { instanceId: string; postmaster?: boolean }>(item: T): T => {
    const spot = known.get(item.instanceId);
    if (!spot) return item;
    return {
      ...item,
      location: spot.location,
      characterId: spot.characterId,
      ...(item.postmaster ? { postmaster: false } : {}),
    };
  };
  return {
    ...armory,
    pieces: armory.pieces.map(placed),
    weapons: armory.weapons?.map(placed),
    characters: armory.characters.map((character) => {
      const subclassItems = markEquipped(character.subclassItems, known)!;
      const artifacts = markEquipped(character.artifacts, known);
      if (subclassItems === character.subclassItems && artifacts === character.artifacts) {
        return character;
      }
      return { ...character, subclassItems, ...(artifacts ? { artifacts } : {}) };
    }),
  };
}

function withPlug<T extends { index: number; plugHash?: number }>(
  socket: T,
  sockets: readonly LiveSocket[],
): T {
  const plugHash = sockets[socket.index]?.plugHash;
  return plugHash ? { ...socket, plugHash } : socket;
}

/** `armory` with every targeted item's sockets and energy updated from live apply snapshots. */
export function withKnownSockets(
  armory: Armory,
  known: KnownSockets,
  manifest: Manifest,
): Armory {
  if (known.size === 0) return armory;
  return {
    ...armory,
    pieces: armory.pieces.map((piece) => {
      const snap = known.get(piece.instanceId);
      if (!snap) return piece;
      const armorSockets = piece.armorSockets?.map((s) => withPlug(s, snap.sockets));
      const energy = snap.energy ?? energyWithSockets(piece.energy, piece.armorSockets ?? [], snap.sockets,
        hash => manifest.def("DestinyInventoryItemDefinition", hash)?.plug?.energyCost?.energyCost ?? 0);
      const cosmeticSockets = piece.cosmeticSockets && {
        ...(piece.cosmeticSockets.ornament
          ? { ornament: withPlug(piece.cosmeticSockets.ornament, snap.sockets) }
          : {}),
        ...(piece.cosmeticSockets.shader
          ? { shader: withPlug(piece.cosmeticSockets.shader, snap.sockets) }
          : {}),
      };
      return {
        ...piece,
        ...(armorSockets ? { armorSockets } : {}),
        ...(cosmeticSockets ? { cosmeticSockets } : {}),
        ...(energy ? { energy } : {}),
      };
    }),
    characters: armory.characters.map((character) => {
      const hasSubclass = character.subclassItems.some((s) => known.has(s.instanceId));
      const hasArtifact = character.artifacts?.some((a) => known.has(a.instanceId)) ?? false;
      if (!hasSubclass && !hasArtifact) return character;
      return {
        ...character,
        ...(hasSubclass
          ? {
              subclassItems: character.subclassItems.map((s) => {
                const snap = known.get(s.instanceId);
                return snap
                  ? {
                      ...s,
                      ...subclassSocketsFrom(
                        s.subclass,
                        snap.sockets,
                        Object.keys(s.abilitySockets).map(Number),
                      ),
                    }
                  : s;
              }),
            }
          : {}),
        ...(hasArtifact && character.artifacts
          ? {
              artifacts: character.artifacts.map((a) => {
                const snap = known.get(a.instanceId);
                return snap
                  ? { ...a, perks: artifactPerksFrom(manifest, a.itemHash, snap.sockets) }
                  : a;
              }),
            }
          : {}),
      };
    }),
  };
}
