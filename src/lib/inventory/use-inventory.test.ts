import { expect, test } from "vitest";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { BUCKETS } from "./buckets";
import { buildInventory } from "./build";
import { locate, type MoveOp } from "./moves";
import { inventoryView } from "./use-inventory";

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
  const first = inventoryView({ base: inventory(), moves: [], locks: [] }).data!;
  expect(inventoryView({ base: inventory(), moves: [], locks: [] }, first).data).toBe(first);
  const refreshed = inventory();
  refreshed.vault[BUCKETS.helmet][1].stats = { health: 25 };
  const next = inventoryView({ base: refreshed, moves: [], locks: [] }, first).data!;
  expect(next).toEqual(refreshed);
  expect(next.characters).toBe(first.characters);
  expect(locate(next, "a")!.item).toBe(locate(first, "a")!.item);
  expect(locate(next, "b")!.item.stats).toEqual({ health: 25 });
  expect(inventoryView({ base: undefined, moves: [], locks: [] }, next).data).toBeUndefined();
});

test("queue acknowledgements preserve the view, while a partial move and rollback update it", () => {
  const base = inventory();
  const move: MoveOp = {
    id: 1, itemKey: "a", to: { kind: "character", characterId: "c", equipped: true }, status: "pending", at: 1,
  };
  const lock = { id: 2, instanceId: "b", locked: true, status: "pending" as const, at: 1 };
  const pending = inventoryView({ base, moves: [move], locks: [lock] }).data!;
  expect(locate(pending, "a")!.place).toMatchObject({ equipped: true });
  expect(locate(pending, "b")!.item.locked).toBe(true);
  const done = { ...move, status: "done" as const, at: 2 };
  const acknowledged = inventoryView({
    base: inventory(), moves: [done], locks: [{ ...lock, status: "done", at: 3 }],
  }, pending);
  expect(acknowledged.data).toBe(pending);
  const landed = { ...done, to: { kind: "character" as const, characterId: "c" } };
  const corrected = inventoryView({ base, moves: [landed], locks: [] }, pending).data!;
  expect(locate(corrected, "a")!.place).toMatchObject({ equipped: false });
  expect(locate(corrected, "b")!.item.locked).toBe(false);
  expect(inventoryView({ base, moves: [], locks: [] }, corrected).data).toEqual(base);
});
