import { beforeEach, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "../armory/fetch";
import { BUCKETS } from "../inventory/buckets";
import type { InventoryItem, ManagerInventory } from "../inventory/build";
import type { MoveOutcome } from "../inventory/move-queue";

const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock("@/lib/toast", () => ({ toast }));

const requestMoves = vi.fn();
vi.mock("@/lib/inventory/move-queue", () => ({
  recentlyMoved: () => new Set(),
  requestMoves: (...args: unknown[]) => requestMoves(...args),
}));

let inventory: ManagerInventory;
vi.mock("@/lib/inventory/use-inventory", () => ({
  settleMoves: () => {},
  peekInventory: () => ({ inventory, membershipId: "m" }),
}));

const { moveGear } = await import("./gear-move");
const { cancelApplyProgress, dismissApplyProgress, getApplyProgress } = await import("./apply-progress");

const gun = (key: string) =>
  ({ key, instanceId: key, name: key, classType: 3, bucketHash: BUCKETS.kinetic, transferStatus: 0 }) as InventoryItem;
const refreshArmory = vi.fn();

const move = (ids: string[]) =>
  moveGear({
    target: { kind: "set", setId: "s" },
    name: "Raid",
    gear: ids.map((instanceId) => ({ instanceId, name: instanceId })),
    character: { id: "H", classType: 1 } as ArmoryCharacter,
    refreshArmory,
    queryClient: {} as QueryClient,
  });

/** The items sent to Bungie, in order. */
const sent = () => requestMoves.mock.calls.map(([steps]) => (steps as { item: InventoryItem }[]).at(-1)!.item.key);
const statuses = () => getApplyProgress()!.steps.map((s) => `${s.name} ${s.status}`);
const refuse = (message: string, extra = {}): MoveOutcome => ({ ok: false, title: "", message, done: 0, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  dismissApplyProgress();
  requestMoves.mockReset().mockResolvedValue({ ok: true });
  refreshArmory.mockImplementation(async () => ({ data: {}, mintedAt: Date.now(), isSuccess: true, error: null }));
  inventory = {
    characters: [{ id: "H", classType: 1, equipped: {}, inventory: {}, postmaster: [] }],
    vault: { [BUCKETS.kinetic]: ["a", "b", "c"].map(gun) },
    vaultCount: 3,
    vaultCapacity: 700,
    account: {},
  } as unknown as ManagerInventory;
});

test("moves each item and finishes the card", async () => {
  await move(["a", "b", "c"]);
  expect(sent()).toEqual(["a", "b", "c"]);
  expect(getApplyProgress()).toMatchObject({ finished: "ok", notes: [] });
});

test("Cancel lets the item being moved finish, then stops", async () => {
  requestMoves.mockImplementationOnce(async () => {
    await cancelApplyProgress();
    return { ok: true };
  });
  await move(["a", "b", "c"]);
  expect(sent()).toEqual(["a"]);
  expect(getApplyProgress()?.finished).toBe("cancelled");
  expect(statuses()).toEqual(["a ok", "b skipped", "c skipped"]);
});

test("an item Bungie refuses is reported, and the rest still move", async () => {
  requestMoves.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(refuse("No space"));
  await move(["a", "b", "c"]);
  expect(sent()).toEqual(["a", "b", "c"]);
  expect(getApplyProgress()).toMatchObject({ finished: "partial", notes: ["No space: b"] });
});

test("a sign-in that ends mid-move stops it, without re-reading the profile", async () => {
  requestMoves.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(refuse("Not signed in", { reauth: true }));
  await move(["a", "b", "c"]);
  expect(sent()).toEqual(["a", "b"]);
  expect(statuses()).toEqual(["a ok", "b fail", "c skipped"]);
  expect(refreshArmory).toHaveBeenCalledTimes(1);
});

test("with its card dismissed it carries on and ends with a toast", async () => {
  requestMoves.mockImplementationOnce(async () => {
    dismissApplyProgress();
    return { ok: true };
  });
  await move(["a", "b", "c"]);
  expect(sent()).toEqual(["a", "b", "c"]);
  expect(getApplyProgress()).toBeNull();
  expect(toast.success).toHaveBeenCalledWith("Raid gear moved", undefined);
});

test("a second move is refused while one runs", async () => {
  await Promise.all([move(["a"]), move(["b"])]);
  expect(sent()).toEqual(["a"]);
  expect(toast.info).toHaveBeenCalledWith("Wait for your gear to finish moving");
});
