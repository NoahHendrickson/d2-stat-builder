import { expect, test } from "vitest";
import { SLOT_BUCKETS, WEAPON_SLOT_BUCKETS } from "../armory/stats";
import type { ActivitySet } from "./activity-sets";
import { setGearCounts } from "./set-gear-counts";
import type { SavedLoadout } from "./types";

// Item hash -> bucket: 1-5 the armor slots, 6 kinetic, 7 power, 8 a subclass.
const BUCKET_OF: Record<number, number> = {
  1: SLOT_BUCKETS.helmet,
  2: SLOT_BUCKETS.arms,
  3: SLOT_BUCKETS.chest,
  4: SLOT_BUCKETS.legs,
  5: SLOT_BUCKETS.classItem,
  6: WEAPON_SLOT_BUCKETS.kinetic,
  7: WEAPON_SLOT_BUCKETS.power,
  8: 3284755031,
};
const manifest = {
  def: (_table: string, hash: number | undefined) =>
    hash && BUCKET_OF[hash] ? { inventory: { bucketTypeHash: BUCKET_OF[hash] } } : undefined,
} as unknown as Parameters<typeof setGearCounts>[2];

const saved = (id: string, items: { id?: string; hash: number }[]) =>
  ({ id, loadout: { equipped: items } }) as unknown as SavedLoadout;

const set = (...loadoutIds: string[]): ActivitySet => ({
  id: "s",
  name: "Raid",
  characterId: "1",
  classType: 1,
  slots: loadoutIds.map((loadoutId, index) => ({ index, loadoutId })),
});

const armor = (tag: string) => [1, 2, 3, 4, 5].map((hash) => ({ id: `${tag}${hash}`, hash }));

test("counts each piece once however many slots use it", () => {
  const loadouts = [
    saved("a", armor("x")),
    // Same arms, chest, legs and class item; a different helmet.
    saved("b", [{ id: "y1", hash: 1 }, ...armor("x").slice(1)]),
    saved("c", armor("x")),
  ];
  expect(setGearCounts(set("a", "b", "c"), loadouts, manifest, new Map())).toEqual({
    helmet: 2,
    arms: 1,
    chest: 1,
    legs: 1,
    classItem: 1,
    kinetic: 0,
    energy: 0,
    power: 0,
  });
});

test("counts weapons, skips subclasses, deleted loadouts and unknown items, and falls back to the armory", () => {
  const loadouts = [
    saved("a", [
      { id: "k1", hash: 6 },
      { id: "k2", hash: 6 },
      { id: "p1", hash: 7 },
      { hash: 8 },
      { id: "mystery", hash: 99 },
      { id: "new-legs", hash: 98 },
    ]),
    saved("b", [{ id: "k1", hash: 6 }]),
  ];
  const pieces = new Map([["new-legs", { slot: "legs" as const }]]);
  expect(setGearCounts(set("a", "b", "deleted"), loadouts, manifest, pieces)).toEqual({
    helmet: 0,
    arms: 0,
    chest: 0,
    legs: 1,
    classItem: 0,
    kinetic: 2,
    energy: 0,
    power: 1,
  });
});

test("an item with no instance id is told apart by its hash", () => {
  const loadouts = [saved("a", [{ hash: 1 }]), saved("b", [{ hash: 1 }, { hash: 2 }])];
  const counts = setGearCounts(set("a", "b"), loadouts, manifest, new Map());
  expect([counts.helmet, counts.arms]).toEqual([1, 1]);
});
