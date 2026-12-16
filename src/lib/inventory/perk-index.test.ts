import { expect, test } from "vitest";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import type { InventoryItem } from "./build";
import { createPerkLookup } from "./perk-index";

const plug = (name: string, category: string) => ({
  displayProperties: { name },
  plug: { plugCategoryIdentifier: category },
});
const items: Record<number, object> = {
  10: plug("Aggressive Frame", "intrinsics"),
  20: plug("Kill Clip", "frames"),
  30: plug("Veist Stinger", "origins"),
  31: plug("Hakke Breach Armaments", "origins"),
};
const manifest = {
  def: (_table: string, hash: number | null | undefined) => (hash == null ? undefined : items[hash]),
} as unknown as Manifest;
const profile = {
  itemComponents: {
    sockets: { data: { w: { sockets: [10, 20, 30].map((plugHash) => ({ plugHash, isVisible: true })) } } },
    reusablePlugs: { data: { w: { plugs: { 2: [{ plugItemHash: 30 }, { plugItemHash: 31 }] } } } },
  },
} as unknown as DestinyProfileResponse;

test("lists a weapon's origin traits among its perks and on their own", () => {
  const lookup = createPerkLookup(profile, manifest);
  const weapon = { instanceId: "w", itemType: 3 } as InventoryItem;
  expect(lookup.perks(weapon)).toEqual([
    "aggressive frame",
    "kill clip",
    "veist stinger",
    "hakke breach armaments",
  ]);
  expect(lookup.origins(weapon)).toEqual(["veist stinger", "hakke breach armaments"]);
});

test("keeps a weapon's left and right trait columns apart, without barrel, mods, or origin", () => {
  const items: Record<number, object> = {
    1: plug("Aggressive Frame", "intrinsics"),
    2: plug("Arrowhead Brake", "barrels"),
    3: plug("Outlaw", "frames"),
    4: { ...plug("Outlaw", "frames"), itemTypeDisplayName: "Enhanced Trait" },
    5: plug("Kill Clip", "frames"),
    6: plug("Rampage", "frames"),
    7: plug("Veist Stinger", "origins"),
    8: plug("Backup Mag", "v400.weapon.mod_magazine"),
  };
  const manifest = {
    def: (_table: string, hash: number | null | undefined) => (hash == null ? undefined : items[hash]),
  } as unknown as Manifest;
  const profile = {
    itemComponents: {
      sockets: {
        data: { w: { sockets: [1, 2, 4, 5, 7, 8].map((plugHash) => ({ plugHash, isVisible: true })) } },
      },
      reusablePlugs: {
        data: { w: { plugs: { 2: [{ plugItemHash: 3 }, { plugItemHash: 4 }], 3: [{ plugItemHash: 5 }, { plugItemHash: 6 }] } } },
      },
    },
  } as unknown as DestinyProfileResponse;
  const lookup = createPerkLookup(profile, manifest);
  expect(lookup.traits({ instanceId: "w", itemType: 3 } as InventoryItem)).toEqual([
    ["outlaw", "outlaw"],
    ["kill clip", "rampage"],
  ]);
  expect(lookup.traits({ instanceId: "helmet", itemType: 2 } as InventoryItem)).toEqual([[], []]);
});

test("search includes mods and only visible, known roll options without reading detail artwork", () => {
  const defs: Record<number, object> = {
    ...items,
    40: {
      displayProperties: {
        name: "Backup Mag",
        get icon() { throw new Error("detail only"); },
      },
      plug: { plugCategoryIdentifier: "v400.weapon.mod_magazine" },
    },
  };
  const data = {
    itemComponents: {
      sockets: { data: { w: { sockets: [
        { plugHash: 40 }, { plugHash: 20 }, { plugHash: 30, isVisible: false }, { plugHash: 10 },
      ] } } },
      reusablePlugs: { data: { w: { plugs: { 1: [{ plugItemHash: 999 }] } } } },
    },
  } as unknown as DestinyProfileResponse;
  const lookup = createPerkLookup(data, { def: (_: string, hash: number) => defs[hash] } as unknown as Manifest);
  const weapon = { instanceId: "w", itemType: 3 } as InventoryItem;
  expect(lookup.perks(weapon)).toEqual(["aggressive frame", "kill clip", "backup mag"]);
  expect(lookup.origins(weapon)).toEqual([]);
  expect(lookup.traits(weapon)).toEqual([["kill clip"], []]);
});
