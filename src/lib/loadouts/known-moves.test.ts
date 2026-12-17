import { describe, expect, test } from "vitest";
import type { Armory } from "../armory/fetch";
import { planSpares, planTransfers, type EquipItemState } from "../bungie/equip-plan";
import {
  confirmedSockets,
  socketsAfterApply,
  spotsAfterApply,
  withKnownSockets,
  withKnownSpots,
} from "./known-moves";

const CHAR = "c1";
const piece = (instanceId: string, slot: string, location: string, characterId?: string) => ({
  instanceId,
  itemHash: 1,
  slot,
  location,
  characterId,
  isExotic: false,
});
/** What Bungie's profile says before the run: it never changes in these tests. */
const stale = {
  characters: [
    {
      id: CHAR,
      subclassItems: [
        { instanceId: "solar", itemHash: 1, equipped: true },
        { instanceId: "arc", itemHash: 2, equipped: false },
      ],
    },
  ],
  pieces: [
    piece("old-helm", "helmet", "equipped", CHAR),
    piece("helm-a", "helmet", "vault"),
    piece("boots", "legs", "vault"),
    piece("spare", "legs", "inventory", CHAR),
  ],
  weapons: [],
} as unknown as Armory;

const ok = (itemInstanceId: string, vaulted?: string[]) => ({ itemInstanceId, ok: true, vaulted });
const stateOf = (armory: Armory, id: string): EquipItemState => {
  const p = armory.pieces.find((x) => x.instanceId === id)!;
  return { itemInstanceId: id, itemHash: p.itemHash, location: p.location, characterId: p.characterId };
};

describe("a loadout planned after another one in the same run", () => {
  test("the old profile would move a piece from a vault it already left", () => {
    expect(planTransfers([stateOf(stale, "boots")], CHAR)).toEqual([
      { itemId: "boots", itemReferenceHash: 1, transferToVault: false, characterId: CHAR },
    ]);
  });

  test("a piece the last loadout equipped needs no move, even if the profile lags", () => {
    const known = spotsAfterApply(new Map(), stale, [ok("helm-a"), ok("boots")], CHAR);
    const armory = withKnownSpots(stale, known);
    expect(planTransfers([stateOf(armory, "boots")], CHAR)).toEqual([]);
  });

  test("what a piece replaced is shown in the inventory", () => {
    const known = spotsAfterApply(new Map(), stale, [ok("helm-a")], CHAR);
    expect(known.get("old-helm")).toEqual({ location: "inventory", characterId: CHAR });
  });

  test("a spare vaulted to make room is back in the vault, and moved for again", () => {
    const known = spotsAfterApply(new Map(), stale, [ok("boots", ["spare"])], CHAR);
    const armory = withKnownSpots(stale, known);
    expect(planTransfers([stateOf(armory, "spare")], CHAR)).toEqual([
      { itemId: "spare", itemReferenceHash: 1, transferToVault: false, characterId: CHAR },
    ]);
  });

  test("a vaulted spare is no longer offered to make room again", () => {
    const known = spotsAfterApply(new Map(), stale, [ok("boots", ["spare"])], CHAR);
    const armory = withKnownSpots(stale, known);
    const next = { itemInstanceId: "x", itemHash: 1, location: "vault" as const };
    const pieces = [...armory.pieces, piece("x", "legs", "vault")] as never[];
    expect(planSpares(pieces, [next], CHAR)).toEqual({});
  });

  test("a failed piece stays where the profile says, but its vaulted spare doesn't", () => {
    const known = spotsAfterApply(
      new Map(),
      stale,
      [{ itemInstanceId: "boots", ok: false, vaulted: ["spare"] }],
      CHAR,
    );
    expect(known.has("boots")).toBe(false);
    expect(known.get("spare")).toEqual({ location: "vault" });
  });

  test("a piece that reached the character but didn't equip is in its inventory", () => {
    const known = spotsAfterApply(
      new Map(),
      stale,
      [{ itemInstanceId: "boots", ok: false, staged: true }],
      CHAR,
    );
    const armory = withKnownSpots(stale, known);
    expect(known.get("boots")).toEqual({ location: "inventory", characterId: CHAR });
    expect(planTransfers([stateOf(armory, "boots")], CHAR)).toEqual([]);
  });

  test("moves add up across a run", () => {
    const first = spotsAfterApply(new Map(), stale, [ok("helm-a")], CHAR);
    const second = spotsAfterApply(first, withKnownSpots(stale, first), [ok("old-helm")], CHAR);
    expect(second.get("helm-a")).toEqual({ location: "inventory", characterId: CHAR });
    expect(second.get("old-helm")).toEqual({ location: "equipped", characterId: CHAR });
  });

  test("the subclass last equipped is the one that reads as equipped", () => {
    const known = spotsAfterApply(new Map(), stale, [ok("arc")], CHAR);
    const { subclassItems } = withKnownSpots(stale, known).characters[0];
    expect(subclassItems.map((s) => [s.instanceId, s.equipped])).toEqual([
      ["solar", false],
      ["arc", true],
    ]);
  });

  test("the artifact last equipped is the one that reads as equipped", () => {
    const withArtifacts = {
      ...stale,
      characters: [
        {
          ...stale.characters[0],
          artifacts: [
            { instanceId: "art-1", itemHash: 10, equipped: true, perks: { 0: 50 } },
            { instanceId: "art-2", itemHash: 11, equipped: false, perks: {} },
          ],
        },
      ],
    } as unknown as Armory;
    const known = spotsAfterApply(new Map(), withArtifacts, [ok("art-2")], CHAR);
    const { artifacts } = withKnownSpots(withArtifacts, known).characters[0];
    expect(artifacts?.map((a) => [a.instanceId, a.equipped])).toEqual([
      ["art-1", false],
      ["art-2", true],
    ]);
  });

  test("a sockets-only receipt frees the old mod's energy for the next slot, keeping unmanaged costs", () => {
    const armory = { ...stale, pieces: [{
      ...stale.pieces[0], energy: { capacity: 10, used: 5 },
      armorSockets: [{ index: 1, plugHash: 10 }],
    }] } as Armory;
    const manifest = { def: (_: string, hash?: number | null) => ({ plugWhitelist: [], reusablePlugItems: [], plug: { energyCost: { energyCost: hash === 10 ? 3 : 0 } } }) };
    const known = socketsAfterApply(new Map(), { "old-helm": { sockets: [{}, { plugHash: 20 }], confirmed: true } });
    const updated = withKnownSockets(armory, known, manifest);
    expect(updated.pieces[0].energy).toEqual({ capacity: 10, used: 2 });
    expect(known.get("old-helm")?.energy).toBeUndefined();
  });

  test("withKnownSockets updates armor mods, cosmetics, energy, subclass and artifact perks", () => {
    const rich = {
      characters: [
        {
          id: CHAR,
          subclassItems: [
            {
              instanceId: "solar",
              itemHash: 1,
              subclass: "Solar",
              equipped: true,
              abilitySockets: { 2: 200 },
              aspectSockets: { 5: 300 },
              fragmentSockets: { 7: 400 },
            },
          ],
          artifacts: [{ instanceId: "art-1", itemHash: 10, equipped: true, perks: { 0: 500 } }],
        },
      ],
      pieces: [
        {
          ...piece("helm-a", "helmet", "equipped", CHAR),
          energy: { capacity: 10, used: 3 },
          armorSockets: [
            { index: 0, kind: "general", category: "enhancements.v2_general", plugHash: 10 },
            { index: 1, kind: "other", category: "enhancements.v2_head", plugHash: 20 },
          ],
          cosmeticSockets: {
            ornament: { index: 10, plugHash: 900 },
            shader: { index: 11, plugHash: 901 },
          },
        },
      ],
      weapons: [],
    } as unknown as Armory;
    const sparse = (map: Record<number, { plugHash: number; isVisible?: boolean; isEnabled?: boolean }>) => {
      const max = Math.max(...Object.keys(map).map(Number));
      return Array.from({ length: max + 1 }, (_, i) => map[i] ?? {});
    };
    const manifest = {
      def: (table: string, hash: number | null | undefined) => {
        if (table === "DestinyInventoryItemDefinition" && hash === 10) {
          return {
            sockets: {
              socketEntries: [
                { socketTypeHash: 100, singleInitialItemHash: 999, reusablePlugSetHash: 1 },
                { socketTypeHash: 100, singleInitialItemHash: 999, reusablePlugSetHash: 1 },
                { socketTypeHash: 100, singleInitialItemHash: 999, reusablePlugSetHash: 1 },
              ],
            },
          };
        }
        if (table === "DestinySocketTypeDefinition" && hash === 100) {
          return { plugWhitelist: [{ categoryIdentifier: "artifact_perks" }] };
        }
        if (table === "DestinyPlugSetDefinition" && hash === 1) {
          return { reusablePlugItems: [{ plugItemHash: 501 }, { plugItemHash: 502 }] };
        }
        return undefined;
      },
    };
    const knownSockets = socketsAfterApply(new Map(), {
      "helm-a": {
        sockets: sparse({
          0: { plugHash: 11 },
          1: { plugHash: 21 },
          10: { plugHash: 910 },
          11: { plugHash: 911 },
        }),
        energy: { capacity: 10, used: 7 },
      },
      solar: {
        sockets: sparse({
          2: { plugHash: 201 },
          5: { plugHash: 301 },
          6: { plugHash: 302 },
          7: { plugHash: 401 },
          8: { plugHash: 402 },
          9: { plugHash: 499, isVisible: false },
        }),
      },
      "art-1": {
        sockets: [{ plugHash: 501 }, { plugHash: 502 }, { plugHash: 999 }],
      },
    });
    const updated = withKnownSockets(rich, knownSockets, manifest as never);
    expect(updated.pieces[0].energy).toEqual({ capacity: 10, used: 7 });
    expect(updated.pieces[0].armorSockets?.map((s) => s.plugHash)).toEqual([11, 21]);
    expect(updated.pieces[0].cosmeticSockets?.ornament?.plugHash).toBe(910);
    expect(updated.pieces[0].cosmeticSockets?.shader?.plugHash).toBe(911);
    expect(updated.characters[0].subclassItems[0]).toMatchObject({
      abilitySockets: { 2: 201 },
      aspectSockets: { 5: 301, 6: 302 },
      fragmentSockets: { 7: 401, 8: 402 },
    });
    expect(updated.characters[0].artifacts?.[0].perks).toEqual({ 0: 501, 1: 502 });
  });
});

describe("confirmedSockets", () => {
  test("keeps only the states Bungie confirmed", () => {
    const all = socketsAfterApply(new Map(), {
      a: { sockets: [{ plugHash: 1 }], confirmed: true },
      b: { sockets: [{ plugHash: 2 }] },
    });
    expect([...confirmedSockets(all).keys()]).toEqual(["a"]);
  });
});
