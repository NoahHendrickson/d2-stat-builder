import { expect, test, vi } from "vitest";
import { BUCKETS } from "./buckets";
import type { InventoryItem, ManagerInventory } from "./build";
import { applyLocks, lockOps, requestLock, settledLocks, type LockOp } from "./lock-queue";

const item = (key: string, locked = false): InventoryItem => ({
  key,
  instanceId: key,
  itemHash: 1,
  name: key,
  typeName: "",
  itemType: 3,
  classType: 3,
  tierType: 5,
  bucketHash: BUCKETS.kinetic,
  quantity: 1,
  locked,
  masterworked: false,
  crafted: false,
  enhanced: false,
  deepsight: false,
  transferStatus: 0,
});

const inv = (): ManagerInventory => ({
  characters: [
    {
      id: "c",
      classType: 0,
      raceType: 0,
      light: 0,
      emblemBackgroundPath: "",
      emblemPath: "",
      dateLastPlayed: "",
      stats: {},
      equipped: { [BUCKETS.kinetic]: item("eq") },
      inventory: { [BUCKETS.kinetic]: [item("inv")] },
      postmaster: [],
    },
  ],
  vault: { [BUCKETS.kinetic]: [item("v1", true), item("v2")] },
  vaultCount: 2,
  account: {},
  accountCapacity: {},
  currencies: [],
});

const op = (id: number, instanceId: string, locked: boolean, extra: Partial<LockOp> = {}): LockOp => ({
  id,
  instanceId,
  locked,
  status: "done",
  at: 0,
  ...extra,
});

test("applyLocks sets the latest state per item and leaves untouched lists alone", () => {
  const base = inv();
  const next = applyLocks(base, [op(1, "eq", true), op(2, "v1", false), op(3, "eq", false), op(4, "eq", true)]);
  expect(next.characters[0].equipped[BUCKETS.kinetic].locked).toBe(true);
  expect(next.vault[BUCKETS.kinetic].map((i) => i.locked)).toEqual([false, false]);
  expect(next.characters[0].inventory).toBe(base.characters[0].inventory);
  expect(applyLocks(base, [op(1, "v1", true)])).toBe(base);
});

test("settledLocks drops done ops the profile shows, gone items, and stale ones", () => {
  const base = inv();
  const ops = [
    op(1, "v1", true), // profile agrees
    op(2, "v2", true), // not yet
    op(3, "v2", true, { status: "pending" }),
    op(4, "gone", true),
    op(5, "inv", true, { at: -10 * 60_000 }),
  ];
  expect([...settledLocks(base, ops, 0)].sort()).toEqual([1, 4, 5]);
});

vi.mock("@/lib/toast", () => ({ toast: { loading: () => ({ success: vi.fn() }) } }));
vi.mock("./move-queue", () => ({ scheduleProfileRefetch: vi.fn() }));

test("a confirmed unlock retires the earlier lock before the profile catches up", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
  try {
    const inventory = inv();
    const ctx = { membershipId: "1", queryClient: {} as never };
    requestLock(inventory, [item("inv")], true, ctx);
    requestLock(inventory, [item("inv", true)], false, ctx);
    await vi.waitFor(() => expect(lockOps.get()).toMatchObject([
      { instanceId: "inv", locked: false, status: "done" },
    ]));
  } finally {
    lockOps.set([]);
    vi.unstubAllGlobals();
  }
});

test("a bulk lock publishes all pending changes in one update", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
  const notify = vi.fn();
  const unsubscribe = lockOps.subscribe(notify);
  try {
    requestLock(inv(), [item("inv"), item("v2")], true, { membershipId: "1", queryClient: {} as never });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(lockOps.get().map((o) => o.instanceId)).toEqual(["inv", "v2"]);
    await vi.waitFor(() => expect(lockOps.get().map((o) => o.status)).toEqual(["done", "done"]));
  } finally {
    unsubscribe();
    lockOps.set([]);
    vi.unstubAllGlobals();
  }
});
