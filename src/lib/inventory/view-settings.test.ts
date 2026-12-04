import { expect, test } from "vitest";
import { BUCKETS } from "./buckets";
import type { InventoryItem } from "./build";
import {
  DEFAULT_VIEW,
  groupItems,
  itemComparator,
  loadViewSettings,
  parseViewSettings,
  resetSortAndGrouping,
  SAVED_VIEW_FALLBACK,
  viewSettings,
} from "./view-settings";

const item = (name: string, extra: Partial<InventoryItem> = {}): InventoryItem => ({
  key: name,
  instanceId: name,
  itemHash: 1,
  name,
  typeName: "Helmet",
  itemType: 2,
  classType: 3,
  tierType: 5,
  bucketHash: BUCKETS.helmet,
  quantity: 1,
  locked: false,
  masterworked: false,
  crafted: false,
  enhanced: false,
  deepsight: false,
  transferStatus: 0,
  ...extra,
});

test("parseViewSettings drops unknown keys and falls back to defaults", () => {
  expect(
    parseViewSettings(
      JSON.stringify({
        sort: ["power", "bogus", "power", "tag"],
        weaponGroup: "ammo",
        armorGroup: "rarity",
        vaultTab: "armor",
        layout: "legacy",
        characterColumns: "current",
        tileSize: "small",
        showOrnaments: true,
      }),
      true,
    ),
  ).toEqual({
    sort: ["power", "tag"],
    weaponGroup: "ammo",
    armorGroup: "rarity",
    vaultTab: "armor",
    layout: "legacy",
    characterColumns: "current",
    tileSize: "small",
    showOrnaments: true,
  });
  // Missing or unreadable fields read as a saved view's fallback (character rows).
  // The old single setting carries over to armor; weapons take their default.
  expect(parseViewSettings(JSON.stringify({ vaultGroup: "tier" }), true)).toEqual({ ...SAVED_VIEW_FALLBACK, armorGroup: "tier" });
  expect(
    parseViewSettings(
      JSON.stringify({ weaponGroup: "nope", vaultGroup: "nope", vaultTab: "nope", layout: "nope", characterColumns: 3, tileSize: 50, showOrnaments: "yes" }),
      true,
    ),
  ).toEqual(SAVED_VIEW_FALLBACK);
  expect(parseViewSettings("{", true)).toEqual(SAVED_VIEW_FALLBACK);
  // Groupings that don't apply to the kind (weapons by class, armor by ammo) fall back.
  expect(parseViewSettings(JSON.stringify({ weaponGroup: "class", armorGroup: "ammo" }), true)).toEqual(SAVED_VIEW_FALLBACK);
  expect(parseViewSettings(JSON.stringify({ armorGroup: "type" }), true)).toEqual(SAVED_VIEW_FALLBACK);
});

test("with nothing saved, only a new browser gets legacy columns", () => {
  expect(DEFAULT_VIEW.layout).toBe("legacy");
  expect(SAVED_VIEW_FALLBACK).toEqual({ ...DEFAULT_VIEW, layout: "rows" });
  expect(parseViewSettings(null, true)).toEqual(DEFAULT_VIEW);
  expect(parseViewSettings(null, false)).toEqual(SAVED_VIEW_FALLBACK);
});

test("resetSortAndGrouping resets only the sort and grouping", () => {
  const view = {
    sort: ["tag" as const],
    weaponGroup: "ammo" as const,
    armorGroup: "rarity" as const,
    vaultTab: "armor" as const,
    layout: "legacy" as const,
    characterColumns: "current" as const,
    tileSize: "medium" as const,
    showOrnaments: true,
  };
  expect(resetSortAndGrouping(view)).toEqual({
    sort: DEFAULT_VIEW.sort,
    weaponGroup: DEFAULT_VIEW.weaponGroup,
    armorGroup: DEFAULT_VIEW.armorGroup,
    vaultTab: "armor",
    layout: "legacy",
    characterColumns: "current",
    tileSize: "medium",
    showOrnaments: true,
  });
});

test("itemComparator follows the chain, then the name", () => {
  const items = [
    item("b", { power: 10 }),
    item("a", { power: 10 }),
    item("c", { power: 20, tierType: 6 }),
    item("d", { power: 30 }),
  ];
  const byPower = [...items].sort(itemComparator(["power"], {}));
  expect(byPower.map((i) => i.name)).toEqual(["d", "c", "a", "b"]);
  const byTag = [...items].sort(itemComparator(["tag", "rarity"], { b: { tag: "favorite" }, d: { tag: "junk" } }));
  expect(byTag.map((i) => i.name)).toEqual(["b", "c", "a", "d"]);
});

test("groupItems splits a row in a fixed order and skips labels for one group", () => {
  const items = [item("w", { classType: 2 }), item("t", { classType: 0 }), item("t2", { classType: 0 })];
  expect(groupItems(items, "class").map((g) => [g.label, g.items.map((i) => i.name)])).toEqual([
    ["Titan", ["t", "t2"]],
    ["Warlock", ["w"]],
  ]);
  expect(groupItems(items.slice(1), "class")).toEqual([{ key: "0", items: items.slice(1) }]);
});

test("loadViewSettings skips redundant store notifications when settings are unchanged", () => {
  loadViewSettings();
  let notifications = 0;
  const unsub = viewSettings.subscribe(() => {
    notifications++;
  });
  try {
    loadViewSettings();
    expect(notifications).toBe(0);
  } finally {
    unsub();
  }
});
