import { expect, test } from "vitest";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { BUCKETS } from "./buckets";
import { buildInventory } from "./build";
import { locate, type MoveOp } from "./moves";
import { createInventoryView } from "./use-inventory";

function inventory() {
  const profile = {
    characters: { data: { c: { characterId: "c", classType: 1 } } },
    profileInventory: {
      data: {
        items: ["a", "b"].map((itemInstanceId) => ({
          itemInstanceId, itemHash: 1, bucketHash: BUCKETS.vault,
        })),
      },
    },
  } as unknown as DestinyProfileResponse;
  const manifest = {
    def: (table: string, hash: number) =>
      table === "DestinyInventoryItemDefinition" && hash === 1
        ? { inventory: { bucketTypeHash: BUCKETS.helmet } }
        : undefined,
  } as unknown as Manifest;
  return buildInventory(profile, manifest);
}

test("refreshing preserves unchanged tile props, including after a partial update", () => {
  const select = createInventoryView();
  const first = select(inventory(), [], [])!;
  expect(select(inventory(), [], [])).toBe(first);
  const refreshed = inventory();
  refreshed.vault[BUCKETS.helmet][1].stats = { health: 25 };
  const next = select(refreshed, [], [])!;
  expect(next).toEqual(refreshed);
  expect(next.characters).toBe(first.characters);
  expect(locate(next, "a")!.item).toBe(locate(first, "a")!.item);
  expect(locate(next, "b")!.item.stats).toEqual({ health: 25 });
  expect(select(undefined, [], [])).toBeUndefined();
  expect(select(structuredClone(refreshed), [], [])).not.toBe(next);
});

test("queue acknowledgements preserve the view, while a partial move and rollback update it", () => {
  const select = createInventoryView();
  const base = inventory();
  const move: MoveOp = {
    id: 1, itemKey: "a", to: { kind: "character", characterId: "c", equipped: true }, status: "pending", at: 1,
  };
  const lock = { id: 2, instanceId: "b", locked: true, status: "pending" as const, at: 1 };
  const pending = select(base, [move], [lock])!;
  expect(locate(pending, "a")!.place).toMatchObject({ equipped: true });
  expect(locate(pending, "b")!.item.locked).toBe(true);
  const done = { ...move, status: "done" as const, at: 2 };
  expect(select(base, [done], [{ ...lock, status: "done", at: 3 }])).toBe(pending);
  const landed = { ...done, to: { kind: "character" as const, characterId: "c" } };
  const corrected = select(base, [landed], [])!;
  expect(locate(corrected, "a")!.place).toMatchObject({ equipped: false });
  expect(locate(corrected, "b")!.item.locked).toBe(false);
  expect(select(base, [], [])).toBe(base);
});
