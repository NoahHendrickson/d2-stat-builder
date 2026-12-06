// Where a run of applies has put gear and what plugs it left in their sockets. Bungie's
// profile can lag several seconds behind a move, and a loadout planned from an old profile
// asks to move a piece from where it used to be, which Bungie refuses, or places mods in
// sockets the previous slot just changed. A run is the only thing mutating gear while it
// goes, so what it did is more reliable than a lagging profile.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { Armory } from "../armory/fetch";
import { withSubclassSockets } from "../armory/equipped-subclass";
import type { ArmorLocation } from "../armory/normalize";
import type { ItemResult, LiveItemSnapshot } from "../bungie/equip-server";

export interface GearSpot {
  location: ArmorLocation;
  characterId?: string;
}

/** Instance id → where the run left it. */
export type KnownSpots = ReadonlyMap<string, GearSpot>;

/** Instance id → live sockets and energy after the run last read or modified it. */
export type KnownSockets = ReadonlyMap<string, LiveItemSnapshot>;

/** `known`, plus everything one apply onto `characterId` moved. */
export function spotsAfterApply(
  known: KnownSpots,
  armory: Armory,
  results: readonly Pick<ItemResult, "itemInstanceId" | "ok" | "vaulted" | "staged">[],
  characterId: string,
): KnownSpots {
  const next = new Map(known);
  const gear = [...armory.pieces, ...(armory.weapons ?? [])];
  const char = armory.characters.find((c) => c.id === characterId);
  const subclassIds = char?.subclassItems.map((s) => s.instanceId) ?? [];
  const artifactIds = char?.artifacts?.map((a) => a.instanceId) ?? [];
  const spotOf = (item: (typeof gear)[number]): GearSpot => next.get(item.instanceId) ?? item;

  for (const result of results) {
    for (const id of result.vaulted ?? []) next.set(id, { location: "vault" });
    const id = result.itemInstanceId;
    if (!result.ok) {
      // It made it onto the character before the equip failed.
      const item = result.staged && gear.find((g) => g.instanceId === id);
      if (item && spotOf(item).characterId !== characterId) {
        next.set(id, { location: "inventory", characterId });
      }
      continue;
    }
    if (subclassIds.includes(id)) {
      for (const other of subclassIds) next.delete(other);
      next.set(id, { location: "equipped", characterId });
      continue;
    }
    if (artifactIds.includes(id)) {
      for (const other of artifactIds) next.delete(other);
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
  items: Readonly<Record<string, LiveItemSnapshot>> | undefined,
): KnownSockets {
  if (!items) return known;
  const entries = Object.entries(items);
  if (entries.length === 0) return known;
  const next = new Map(known);
  for (const [id, snapshot] of entries) next.set(id, snapshot);
  return next;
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
      const equippedSubclass = character.subclassItems.find(
        (s) => known.get(s.instanceId)?.location === "equipped",
      );
      const equippedArtifact = character.artifacts?.find(
        (a) => known.get(a.instanceId)?.location === "equipped",
      );
      if (!equippedSubclass && !equippedArtifact) return character;
      return {
        ...character,
        ...(equippedSubclass
          ? {
              subclassItems: character.subclassItems.map((s) => ({
                ...s,
                equipped: s.instanceId === equippedSubclass.instanceId,
              })),
            }
          : {}),
        ...(equippedArtifact && character.artifacts
          ? {
              artifacts: character.artifacts.map((a) => ({
                ...a,
                equipped: a.instanceId === equippedArtifact.instanceId,
              })),
            }
          : {}),
      };
    }),
  };
}

/** `armory` with every targeted item's sockets and energy updated from live apply snapshots. */
export function withKnownSockets(armory: Armory, known: KnownSockets): Armory {
  if (known.size === 0) return armory;
  return {
    ...armory,
    pieces: armory.pieces.map((piece) => {
      const snap = known.get(piece.instanceId);
      if (!snap) return piece;
      const armorSockets = piece.armorSockets?.map((s) =>
        snap.sockets[s.index] !== undefined ? { ...s, plugHash: snap.sockets[s.index] } : s,
      );
      const cosmeticSockets = piece.cosmeticSockets
        ? {
            ...(piece.cosmeticSockets.ornament
              ? {
                  ornament:
                    snap.sockets[piece.cosmeticSockets.ornament.index] !== undefined
                      ? {
                          ...piece.cosmeticSockets.ornament,
                          plugHash: snap.sockets[piece.cosmeticSockets.ornament.index],
                        }
                      : piece.cosmeticSockets.ornament,
                }
              : {}),
            ...(piece.cosmeticSockets.shader
              ? {
                  shader:
                    snap.sockets[piece.cosmeticSockets.shader.index] !== undefined
                      ? {
                          ...piece.cosmeticSockets.shader,
                          plugHash: snap.sockets[piece.cosmeticSockets.shader.index],
                        }
                      : piece.cosmeticSockets.shader,
                }
              : {}),
          }
        : undefined;
      return {
        ...piece,
        ...(armorSockets ? { armorSockets } : {}),
        ...(cosmeticSockets ? { cosmeticSockets } : {}),
        ...(snap.energy ? { energy: snap.energy } : {}),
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
                return snap ? withSubclassSockets(s, snap.sockets) : s;
              }),
            }
          : {}),
        ...(hasArtifact && character.artifacts
          ? {
              artifacts: character.artifacts.map((a) => {
                const snap = known.get(a.instanceId);
                return snap ? { ...a, perks: { ...snap.sockets } } : a;
              }),
            }
          : {}),
      };
    }),
  };
}
