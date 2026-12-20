import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "../armory/fetch";
import { planMove, type MoveRequest } from "../bungie/move-plan";
import { applyMoves } from "../inventory/moves";
import type { GearMoveTarget } from "./gear-job";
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

const queue = await vi.importActual<typeof import("../inventory/move-queue")>("../inventory/move-queue");
const { lockOps } = await import("../inventory/lock-queue");
let inventory: ManagerInventory;
vi.mock("@/lib/inventory/use-inventory", () => ({
  settleMoves: () => {},
  peekInventory: () => ({ inventory: applyMoves(inventory, queue.moveOps.get()), membershipId: "m" }),
}));

const { moveGear } = await import("./gear-move");
const { cancelApplyProgress, dismissApplyProgress, getApplyProgress } = await import("./apply-progress");

const gun = (key: string) =>
  ({ key, instanceId: key, name: key, classType: 3, tierType: 5, locked: false, bucketHash: BUCKETS.kinetic, transferStatus: 0 }) as InventoryItem;
const refreshArmory = vi.fn();

const move = (ids: string[], target: GearMoveTarget = { kind: "set", setId: "s" }) =>
  moveGear({
    target,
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
  expect(getApplyProgress()).toMatchObject({ finished: "partial", notes: ["b — In the vault — No space"] });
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

afterEach(() => {
  queue.moveOps.set([]);
  lockOps.set([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function titan() {
  const owner = {
    ...inventory.characters[0], id: "T", classType: 0,
    equipped: { [BUCKETS.kinetic]: { ...gun("worn"), transferStatus: 1, tierType: 6 } },
    inventory: { [BUCKETS.kinetic]: [gun("loose"), gun("spare")] },
  };
  inventory.characters.push(owner);
  return owner;
}

/** Run the real serial queue against simulated move receipts, including partial hops. */
function simulate(reply: (request: MoveRequest) => unknown = () => ({ ok: true })) {
  vi.useFakeTimers();
  requestMoves.mockImplementation(queue.requestMoves);
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/bungie/move");
    const body: MoveRequest = JSON.parse(String(init.body));
    for (const step of planMove(body)) calls.push(`${step.kind}/${body.itemId}/${step.characterId}`);
    return Response.json(await reply(body));
  });
  return calls;
}

test.each<GearMoveTarget>([{ kind: "set", setId: "s" }, { kind: "slot", characterId: "H", index: 0 }])(
  "uses refreshed gear, swaps only on the source, and pulls loose and vaulted gear ($kind)", async target => {
    refreshArmory.mockImplementationOnce(async () => {
      titan();
      return { data: {}, mintedAt: Date.now(), isSuccess: true };
    });
    const calls = simulate();
    await move(["worn", "loose", "a"], target);
    expect(calls).toEqual(["equip/spare/T", "toVault/worn/T", "fromVault/worn/H",
      "toVault/loose/T", "fromVault/loose/H", "fromVault/a/H"]);
    expect(getApplyProgress()).toMatchObject({ finished: "ok", notes: ["Your Titan equipped spare in place of worn"] });
  },
);

test("fetches a spare from the vault for a worn gun, and leaves armor nothing can replace", async () => {
  titan().inventory[BUCKETS.kinetic] = [gun("loose")];
  const helm = { ...gun("helm"), bucketHash: BUCKETS.helmet, classType: 1 };
  inventory.characters.push({ ...inventory.characters[0], id: "H2", equipped: { [BUCKETS.helmet]: helm } });
  const calls = simulate();
  await move(["worn", "loose", "helm", "a"]);
  expect(calls.slice(3)).toEqual(["fromVault/b/T", "equip/b/T", "toVault/worn/T", "fromVault/worn/H"]);
  expect(getApplyProgress()).toMatchObject({ finished: "partial", notes: [
    "helm — Equipped on your Hunter — Nothing else to equip in that slot on your Hunter", "Your Titan equipped b in place of worn",
  ] });
});

test("a spare that was locked when planned is equipped, and stays locked", async () => {
  titan().inventory[BUCKETS.kinetic] = [{ ...gun("spare"), locked: true }];
  inventory.vault = {};
  const calls = simulate();
  await move(["worn"]);
  expect(calls).toEqual(["equip/spare/T", "toVault/worn/T", "fromVault/worn/H"]);
  expect(getApplyProgress()?.finished).toBe("ok");
});

test("checks pending locks again before equipping and continues after a blocked swap", async () => {
  titan().inventory[BUCKETS.kinetic] = [gun("spare")];
  requestMoves.mockImplementationOnce(async () => {
    lockOps.set([{ id: 1, instanceId: "spare", locked: true, status: "pending", at: Date.now() }]);
    return { ok: true };
  });
  await move(["a", "worn", "b"]);
  expect(sent()).toEqual(["a", "b"]);
  expect(statuses()).toEqual(["a ok", "worn fail", "b ok"]);
  expect(getApplyProgress()?.notes[0]).toMatch(/worn.*Equipped on your Titan.*spare is locked/);
});

test.each(["spare", "worn", "vault"])("reports the actual location after a refusal at %s and keeps moving", async failure => {
  titan();
  const calls = simulate(({ itemId }) => {
    if (itemId === (failure === "spare" ? "spare" : "worn")) {
      return { ok: false, error: "Refused", landed: failure === "vault" ? { kind: "vault" } : null };
    }
    return { ok: true };
  });
  await move(["worn", "loose", "a"]);
  expect(calls.includes("toVault/worn/T")).toBe(failure !== "spare");
  expect(statuses()).toEqual(["worn fail", "loose ok", "a ok"]);
  const where = { spare: "Equipped on your Titan", worn: "On your Titan", vault: "In the vault" }[failure];
  expect(getApplyProgress()?.notes[0]).toMatch(new RegExp(`^worn.*${where}.*Refused`));
  expect(getApplyProgress()?.notes.length).toBe(failure === "spare" ? 1 : 2);
});

test("stopping during the swap finishes that weapon and skips the next", async () => {
  titan();
  const calls = simulate(async ({ itemId }) => {
    if (itemId === "spare") await cancelApplyProgress();
    return { ok: true };
  });
  await move(["worn", "loose"]);
  expect(calls).toEqual(["equip/spare/T", "toVault/worn/T", "fromVault/worn/H"]);
  expect(statuses()).toEqual(["worn ok", "loose skipped"]);
  expect(getApplyProgress()?.finished).toBe("cancelled");
});

test("a failed second hop can fill the vault and prevent the next swap", async () => {
  const owner = titan();
  inventory.vault = {};
  inventory.vaultCount = 0;
  inventory.vaultCapacity = 1;
  inventory.characters.push({ ...owner, id: "W", classType: 2,
    equipped: { [BUCKETS.kinetic]: gun("second") }, inventory: { [BUCKETS.kinetic]: [gun("backup")] } });
  const calls = simulate(({ itemId }) => itemId === "worn"
    ? { ok: false, error: "Refused", landed: { kind: "vault" } } : { ok: true });
  await move(["worn", "second"]);
  expect(calls).toEqual(["equip/loose/T", "toVault/worn/T", "fromVault/worn/H"]);
  expect(getApplyProgress()?.notes).toEqual([
    expect.stringMatching(/second.*Equipped on your Warlock.*Vault is full/),
    "worn — In the vault — Refused", "Your Titan equipped loose in place of worn",
  ]);
});

test.each(["refused", "lost", "incomplete", "stale"])("rechecks space and locks before another swap (%s)", async result => {
  const carried = Array.from({ length: 8 }, (_, i) => gun(String(i)));
  inventory.characters[0].inventory[BUCKETS.kinetic] = carried;
  titan();
  const calls = simulate(({ itemId }) => {
    if (itemId !== "a") return { ok: true };
    lockOps.set([{ id: 1, instanceId: "loose", locked: true, status: "pending", at: Date.now() }]);
    if (result === "refused") return { ok: false, error: "Refused" };
    refreshArmory.mockImplementationOnce(async () => {
      if (result === "stale") return { data: {}, mintedAt: Date.now() - 500, isSuccess: true };
      inventory = applyMoves(inventory, [{ itemKey: "a", to: { kind: "character", characterId: "H" } }]);
      return { data: { incomplete: result === "incomplete" }, mintedAt: Date.now(), isSuccess: true };
    });
    throw Error("Lost response");
  });
  await move(["a", "worn", ...carried.map(i => i.key)]);
  if (result === "refused") {
    expect(calls).toEqual(["fromVault/a/H", "equip/spare/T", "toVault/worn/T", "fromVault/worn/H"]);
    expect(statuses()).toEqual(["a fail", "worn ok"]);
  } else {
    expect(calls).toEqual(["fromVault/a/H"]);
    expect(getApplyProgress()?.notes[0]).toMatch(result === "lost" ? /No room/ : /Stopped/);
  }
});
