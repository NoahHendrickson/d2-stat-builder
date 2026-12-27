import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Armory } from "../armory/fetch";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import type { SetCheck, SetCheckState } from "./set-check";
import type { SetSlotPlan } from "./slot-match";
import type { SetStaging } from "./set-staging";
import type { LoadoutWeapon } from "../armory/weapons";

const fetchInGameLoadouts = vi.fn();
const planSetSlots = vi.fn();

class InGameLoadoutsError extends Error {
  constructor(
    message: string,
    readonly reauth: boolean,
  ) {
    super(message);
  }
}

vi.mock("./ingame-save", async (original) => ({
  ...await original<typeof import("./ingame-save")>(),
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  InGameLoadoutsError,
}));
vi.mock("./slot-match", () => ({ planSetSlots: (...args: unknown[]) => planSetSlots(...args) }));
// rereadProfile waits between its tries; the waits don't matter here.
vi.mock("../sleep", () => ({ sleep: async () => {} }));

const { holdSlotsSettling, inGameLoadoutsKey, recordSlotWrite, rememberRead, storeSlotsRead } = await import("./ingame-save");
const { applyStuck, checkActivitySet, checkForRun, setCheckView, withCheckDeadline, previewStillHolds, reusableCheck } = await import("./set-check");

let set: ActivitySet;
let liveArmory: Armory;
const inGame = { stamp: { receivedAt: Date.now(), started: Date.now(), epoch: 0, sequence: 1 }, slots: [], identifiers: { names: [], icons: [], colors: [] }, mintedAt: 1, serverNow: 1 };
const check = (overrides: Partial<Parameters<typeof checkActivitySet>[0]> = {}, mode?: Parameters<typeof checkActivitySet>[1]) =>
  checkActivitySet({
    queryClient: new QueryClient(),
    set,
    loadouts: [],
    refreshArmory: async () => ({ data: liveArmory, mintedAt: 1, isSuccess: true, error: null }),
    manifest: {} as Manifest,
    ...overrides,
  }, mode);

beforeEach(() => {
  set = { id: "s", name: "Raid", characterId: crypto.randomUUID(), classType: 0, slots: [] };
  liveArmory = { characters: [{ id: set.characterId }], pieces: [{ instanceId: "new" }] } as unknown as Armory;
  fetchInGameLoadouts.mockReset().mockResolvedValue(inGame);
  planSetSlots.mockReset().mockReturnValue([]);
});

describe("checkActivitySet", () => {

  test("plans from the profile and slots it just read", async () => {
    const result = await check();
    expect(result).toMatchObject({ kind: "checked", forced: false, profile: { data: liveArmory }, inGame });
    expect(planSetSlots.mock.calls[0][0]).toMatchObject({ armory: liveArmory, inGame, forceAll: false });
  });

  test("a complete cached response can show both matches and updates without a retry", async () => {
    const now = Date.now();
    const slots = { ...inGame, mintedAt: now - 60_000, serverNow: now, stamp: { ...inGame.stamp, receivedAt: now } };
    const profile = { data: liveArmory, mintedAt: now - 25_000, isSuccess: true, error: null };
    const refreshArmory = vi.fn().mockResolvedValue(profile);
    fetchInGameLoadouts.mockResolvedValue(slots);
    const plans = [{ index: 0, kind: "exact", gear: [] }, { index: 1, kind: "apply", gear: [] }];
    planSetSlots.mockReturnValue(plans);
    expect(await check({ refreshArmory })).toMatchObject({ kind: "checked", forced: false, plans });
    expect(fetchInGameLoadouts).toHaveBeenCalledOnce();
    expect(refreshArmory).toHaveBeenCalledOnce();
    expect(planSetSlots.mock.calls[0][0]).toMatchObject({ forceAll: false, inGame: slots });
  });

  test("Apply rechecks after 15 seconds in the dialog regardless of Bungie cache age", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      const manifest = {} as Manifest;
      const slots = { ...inGame, mintedAt: now - 25_000, serverNow: now, stamp: { ...inGame.stamp, receivedAt: now } };
      fetchInGameLoadouts.mockResolvedValue(slots);
      const refreshArmory = vi.fn(async () => ({ data: liveArmory, mintedAt: now - 25_000, isSuccess: true, error: null }));
      const preview = await check({ manifest, refreshArmory });
      vi.advanceTimersByTime(15_000);
      expect(reusableCheck(preview, set, [], manifest, liveArmory)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(reusableCheck(preview, set, [], manifest, liveArmory)).toBe(false);
      const result = await checkForRun({ set, loadouts: [], manifest, refreshArmory, preview,
        armory: liveArmory, queryClient: new QueryClient(), forceAll: false });
      expect(result).toMatchObject({ kind: "checked", forced: false });
      expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
      expect(refreshArmory).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("inventory older than a confirmed check retries once, then stays Unsure until it catches up", async () => {
    const profile = { data: liveArmory, mintedAt: 100, isSuccess: true, error: null };
    const refreshArmory = vi.fn().mockResolvedValue(profile);
    const request = { set, refreshArmory };
    expect(await check(request)).toMatchObject({ kind: "checked" });
    refreshArmory.mockResolvedValueOnce({ ...profile, mintedAt: 90 }).mockResolvedValueOnce({ ...profile, mintedAt: 90 });
    expect(await check(request)).toMatchObject({ kind: "unsure", reason: "inventory" });
    expect(refreshArmory).toHaveBeenCalledTimes(3);
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
    expect(await check(request)).toMatchObject({ kind: "checked" });
    expect(refreshArmory).toHaveBeenCalledTimes(4);
  });

  test.each([
    { reason: "pre-save slots", epoch: 1, slotAge: 4000, inventoryAge: 0, slotCalls: 2, profileCalls: 1 },
    { reason: "pre-save inventory", epoch: 1, slotAge: 0, inventoryAge: 4000, slotCalls: 1, profileCalls: 2 },
    { reason: "newer accepted slots", epoch: 0, slotAge: 4000, inventoryAge: 0, slotCalls: 2, profileCalls: 1 },
  ])("a quick swap retries only the lagging response ($reason)", async ({
    reason, epoch, slotAge, inventoryAge, slotCalls, profileCalls,
  }) => {
    const { characterId } = set;
    const now = Date.now();
    const stamp = { started: now, receivedAt: now, epoch, sequence: 2 };
    const latest = { ...inGame, stamp, mintedAt: now, serverNow: now };
    if (reason === "newer accepted slots") {
      rememberRead(characterId, { ...latest, mintedAt: now - 1000, stamp: { ...stamp, sequence: 1 } });
    } else {
      recordSlotWrite(characterId, now - 3000);
    }
    fetchInGameLoadouts.mockResolvedValueOnce({ ...latest, mintedAt: now - slotAge })
      .mockResolvedValue({ ...latest, stamp: { ...stamp, sequence: 3 } });
    const profile = { data: liveArmory, mintedAt: now, isSuccess: true, error: null };
    const refreshArmory = vi.fn().mockResolvedValueOnce({ ...profile, mintedAt: now - inventoryAge })
      .mockResolvedValue(profile);
    const result = await check({ refreshArmory });
    expect(result).toMatchObject({ kind: "checked", forced: false, inGame: { mintedAt: now }, profile: { mintedAt: now } });
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(slotCalls);
    expect(refreshArmory).toHaveBeenCalledTimes(profileCalls);
    expect(planSetSlots).toHaveBeenCalledOnce();
  });

  function pageAndReplies() {
    const queryClient = new QueryClient();
    const now = Date.now();
    const slot = { index: 1, empty: false, nameHash: 1, iconHash: 2, colorHash: 3,
      items: [{ itemInstanceId: "helmet", itemHash: 4, plugs: { 0: 5 } }] };
    const page = {
      stamp: { started: now, receivedAt: now, epoch: 0, sequence: 1 }, mintedAt: now, serverNow: now,
      identifiers: { names: [{ hash: 1, name: "Raid" }], icons: [{ hash: 2, path: "a" }], colors: [{ hash: 3, path: "b" }] },
      slots: [slot, { ...slot, index: 2 }],
    };
    set.slots = [{ index: 1, loadoutId: "build" }];
    const first = structuredClone(page);
    first.mintedAt -= 30_000;
    first.stamp.sequence = 2;
    first.slots[1].iconHash = 56; // Outside the set.
    const retry = structuredClone(first);
    retry.stamp.sequence++;
    fetchInGameLoadouts.mockResolvedValueOnce(first).mockResolvedValueOnce(retry);
    return { page, first, retry, queryClient, now };
  }

  test("two older replies that agree on assigned slots keep the verified page copy", async () => {
    const { page, queryClient, now } = pageAndReplies();
    expect(storeSlotsRead(queryClient, set.characterId, page)).toBe(true);
    const refreshArmory = vi.fn(async () => ({ data: liveArmory, isSuccess: true, error: null, mintedAt: now }));
    expect(await check({ queryClient, refreshArmory })).toMatchObject({ kind: "checked", forced: false, inGame: page });
    expect(planSetSlots.mock.calls[0][0].inGame).toBe(page);
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
    expect(refreshArmory).toHaveBeenCalledOnce();
  });

  type Copies = ReturnType<typeof pageAndReplies>;
  test.each<{ name: string; setup: (reads: Copies) => void }>([
    { name: "item changed", setup: ({ first }) => { first.slots[0].items[0].itemInstanceId = "other"; } },
    { name: "plug changed", setup: ({ retry }) => { retry.slots[0].items[0].plugs[0] = 6; } },
    { name: "first label differs", setup: ({ first }) => { first.slots[0].nameHash = 7; } },
    { name: "retry label differs", setup: ({ retry }) => { retry.slots[0].colorHash = 8; } },
    { name: "resolved label differs", setup: ({ retry }) => { retry.identifiers.colors[0].hash = 8; } },
    { name: "missing slot", setup: ({ retry }) => { retry.slots.shift(); } },
    { name: "undated reply", setup: ({ first }) => { first.mintedAt = NaN; } },
    { name: "write", setup: ({ now }) => recordSlotWrite(set.characterId, now) },
    { name: "page closed", setup: ({ queryClient }) => queryClient.removeQueries({ queryKey: inGameLoadoutsKey(set.characterId) }) },
  ])("older replies stay Unsure when $name", async ({ setup }) => {
    const reads = pageAndReplies();
    expect(storeSlotsRead(reads.queryClient, set.characterId, reads.page)).toBe(true);
    setup(reads);
    const refreshArmory = async () => ({ data: liveArmory, isSuccess: true, error: null, mintedAt: reads.now + 3000 });
    expect(await check({ queryClient: reads.queryClient, refreshArmory })).toMatchObject({ kind: "unsure", reason: "slots" });
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
  });

  test("a pending save prevents agreement from verifying the slots", async () => {
    const { queryClient, page } = pageAndReplies();
    expect(storeSlotsRead(queryClient, set.characterId, page)).toBe(true);
    const release = holdSlotsSettling(set.characterId);
    try {
      expect(await check({ queryClient })).toMatchObject({ kind: "unsure", reason: "slots" });
    } finally {
      release();
    }
  });

  test("slot agreement cannot verify an undated inventory", async () => {
    const { queryClient, page } = pageAndReplies();
    expect(storeSlotsRead(queryClient, set.characterId, page)).toBe(true);
    const refreshArmory = async () => ({ data: liveArmory, isSuccess: true, error: null, mintedAt: NaN });
    expect(await check({ queryClient, refreshArmory })).toMatchObject({ kind: "unsure", reason: "inventory" });
  });

  test.each([
    { pageOffset: -1000, replyOffset: 0, expected: "unsure" },
    { pageOffset: 0, replyOffset: -1000, expected: "checked" },
  ])("inventory keeps the reply clock offset $replyOffset through preview reuse", async ({ pageOffset, replyOffset, expected }) => {
    const { now, page, first, retry, queryClient } = pageAndReplies();
    recordSlotWrite(set.characterId, now - 35_000);
    for (const read of [page, first, retry]) read.stamp.epoch = 1;
    page.serverNow += pageOffset;
    page.mintedAt -= 1500;
    first.serverNow += replyOffset;
    retry.serverNow += replyOffset;
    expect(storeSlotsRead(queryClient, set.characterId, page)).toBe(true);
    // Only the clock with a negative offset puts the inventory beyond the post-write margin.
    const manifest = {} as Manifest;
    const refreshArmory = async () => ({ data: liveArmory, isSuccess: true, error: null, mintedAt: now - 33_500 });
    const result = await check({ queryClient, refreshArmory, manifest });
    expect(result.kind).toBe(expected);
    expect(reusableCheck(result, set, [], manifest, liveArmory)).toBe(expected === "checked");
    if (result.kind === "unsure") expect(result.reason).toBe("inventory");
  });

  test("the automatic retry stops after one attempt and respects sign-in failures", async () => {
    fetchInGameLoadouts.mockResolvedValueOnce({ ...inGame, mintedAt: undefined })
      .mockRejectedValueOnce(new InGameLoadoutsError("Sign in again", true));
    expect(await check()).toEqual({ kind: "error", error: "Sign in again", reauth: true });
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a confirmed unsure update goes straight to the requested save plan", async () => {
    fetchInGameLoadouts.mockResolvedValue({ ...inGame, mintedAt: undefined });
    expect(await check({}, "update-unsure")).toMatchObject({ kind: "checked", forced: true });
    expect(fetchInGameLoadouts).toHaveBeenCalledOnce();
    expect(planSetSlots.mock.calls[0][0]).toMatchObject({ forceAll: true });
  });

  test("a slower slots read does not age a profile received first", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      fetchInGameLoadouts.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 4000));
        return { ...inGame, mintedAt: now + 4000, serverNow: now + 4000, stamp: { ...inGame.stamp, receivedAt: now + 4000 } };
      });
      const pending = check({ refreshArmory: async () =>
        ({ data: liveArmory, mintedAt: now - 12_000, isSuccess: true, error: null }) });
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ kind: "checked" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("stale checks can preview moves but never report a match or mismatch", async () => {
    const plans = [{ index: 0, kind: "exact", gear: [] }];
    planSetSlots.mockReturnValue(plans);
    expect(await check()).toMatchObject({ kind: "checked", plans });
    const old = { ...inGame, mintedAt: undefined };
    fetchInGameLoadouts.mockResolvedValueOnce(old).mockResolvedValueOnce(old);
    const stale = await check();
    expect(stale).toMatchObject({ kind: "unsure", reason: "slots", inGame: old, emptying: [], room: [] });
    expect(stale).not.toHaveProperty("plans");
    expect(await check()).toMatchObject({ kind: "checked", plans });
    expect(planSetSlots.mock.calls.map(([arg]) => arg.forceAll)).toEqual([false, true, false]);
  });

  test.each(["undated", "incomplete"])("an %s profile cannot produce slot verdicts", async (kind) => {
    const result = await check({
      refreshArmory: async () => ({
        data: kind === "undated" ? liveArmory : { ...liveArmory, incomplete: true, characters: [] },
        mintedAt: kind === "undated" ? NaN : 1, isSuccess: true, error: null,
      }),
    });
    expect(result).toMatchObject({ kind: "unsure", reason: "inventory", inGame });
    expect(result).not.toHaveProperty("plans");
    if (kind === "incomplete") expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a failed refresh never plans from the page’s profile", async () => {
    const result = await check({
      refreshArmory: async () => ({ error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ kind: "unsure", reason: "inventory", inGame });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a failed refetch's cached profile isn't a read", async () => {
    const result = await check({
      refreshArmory: async () => ({ data: liveArmory, mintedAt: 1, error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ kind: "unsure", reason: "inventory", inGame });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a failed slots read says why, and whether to sign in again", async () => {
    fetchInGameLoadouts.mockRejectedValue(new InGameLoadoutsError("Bungie needs you to sign in again", true));
    expect(await check()).toEqual({ kind: "error", error: "Bungie needs you to sign in again", reauth: true });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a set whose character is gone", async () => {
    const result = await check({
      refreshArmory: async () => ({ data: { ...liveArmory, characters: [] }, mintedAt: 1, isSuccess: true, error: null }),
    });
    expect(result).toEqual({ kind: "error", error: "Its character is no longer on your account", reauth: false });
  });
});

describe("setCheckView: the Apply dialog's check", () => {
  const stale: SetCheck = { kind: "unsure", reason: "slots", inGame, emptying: [], fingerprint: "preview", room: [] };
  const view = (state: Partial<SetCheckState>) =>
    setCheckView({ checking: false, again: false, failed: false, ...state });

  test("opening checks", () => {
    expect(view({ checking: true })).toEqual({ kind: "checking", checkAgain: false });
  });

  test("only a runnable slot with no gear left behind can clear the Apply warning", async () => {
    const empty = await check();
    expect(view({ result: empty }).applyBlocker).toBe("No slots can be applied.");
    const blocked = { kind: "blocked", index: 0, reason: "Missing armor" };
    planSetSlots.mockReturnValueOnce([blocked]);
    expect(view({ result: await check() }).applyBlocker).toBe("No slots can be applied.");
    planSetSlots.mockReturnValueOnce([blocked, { kind: "exact", index: 1, gear: [] }]);
    const result = await check();
    if (result.kind !== "checked") throw new Error("Expected a valid check");
    expect(view({ result }).applyBlocker).toBeUndefined();
    const left = [{ name: "Helmet", reason: "No room" }, { reason: "Refresh your inventory" }];
    expect(view({ result: { ...result, staging: { ...result.staging, left } } })).toMatchObject({
      applyBlocker: "Helmet — No room\nRefresh your inventory",
      checkAgain: true,
    });
  });

  test("an Unsure preview warns about a potential staging failure and still offers a recheck", () => {
    expect(view({ result: { ...stale, left: [{ name: "Helmet", reason: "No room" }] } })).toMatchObject({
      kind: "unsure", applyBlocker: "Helmet — No room", checkAgain: true,
    });
  });

  test("Check again keeps the offer until a fresh check succeeds", async () => {
    expect(view({ result: stale })).toEqual({ ...stale, checkAgain: true });
    expect(view({ checking: true, again: true })).toEqual({ kind: "checking", checkAgain: true });
    expect(view({ again: true, result: stale })).toEqual({ ...stale, checkAgain: true });
    const fresh = await check();
    expect(view({ again: true, result: fresh })).toMatchObject({ kind: "checked", checkAgain: false });
    if (fresh.kind !== "checked") throw new Error("Expected a valid check");
    expect(previewStillHolds(stale, fresh)).toBe(false);
  });

  test("a forced check is current but cannot authorize a normal run", async () => {
    const manifest = {} as Manifest;
    const forced = await check({ manifest }, "resave");
    expect(view({ result: forced })).toMatchObject({ kind: "checked", forced: true, checkAgain: false });
    expect(reusableCheck(forced, set, [], manifest, liveArmory)).toBe(false);
    const fresh = await check({ manifest });
    if (fresh.kind !== "checked") throw new Error("Expected a valid check");
    expect(previewStillHolds(forced, fresh)).toBe(false);
  });

  test("a failed read offers Check again, unless the session is gone", () => {
    expect(view({ result: { kind: "error", error: "Bungie is down", reauth: false } })).toMatchObject({
      kind: "error",
      error: "Bungie is down",
      checkAgain: true,
    });
    expect(view({ failed: true })).toMatchObject({ kind: "error", error: "Couldn't check with Bungie", checkAgain: true });
    expect(view({ result: { kind: "error", error: "Sign in again", reauth: true } })).toMatchObject({
      kind: "error",
      checkAgain: false,
    });
  });

  test("slots read without the profile", () => {
    expect(view({ result: { ...stale, reason: "inventory" } })).toMatchObject({
      kind: "unsure",
      reason: "inventory",
      checkAgain: true,
    });
  });
});

describe("withCheckDeadline", () => {
  test("a check that never answers ends as an error", async () => {
    vi.useFakeTimers();
    try {
      const pending = withCheckDeadline(new Promise<SetCheck>(() => {}), 1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toEqual({ kind: "error", error: "Bungie didn't answer in time", reauth: false });
    } finally {
      vi.useRealTimers();
    }
  });

  test("an answer in time passes through", async () => {
    const answer = { kind: "error", error: "x", reauth: true } as const;
    expect(await withCheckDeadline(Promise.resolve(answer), 1000)).toBe(answer);
  });
});

test("two identical item names cannot conceal a different room-making move", () => {
  const withSpare = (key: string) => ({
    kind: "checked", forced: false, plans: [], emptying: [], staging: { room: [{ item: { key, name: "Helmet" }, to: { kind: "vault" } }] },
  }) as unknown as Extract<SetCheck, { kind: "checked" }>;
  expect(previewStillHolds(withSpare("a"), withSpare("a"))).toBe(true);
  expect(previewStillHolds(withSpare("a"), { ...withSpare("b"), forced: true })).toBe(false);
  const unsure: SetCheck = { kind: "unsure", reason: "slots", inGame, emptying: [], fingerprint: "set", room: withSpare("a").staging.room };
  const confirmed = { ...withSpare("a"), fingerprint: "set", forced: true };
  expect(previewStillHolds(unsure, confirmed)).toBe(true);
  expect(previewStillHolds(unsure, { ...confirmed, staging: withSpare("b").staging })).toBe(false);
});

describe("applyStuck", () => {
  const CHAR = "me";
  /** A runnable slot that equips `gear`, and whose in-game slot also holds `inGame`. */
  const slot = (index: number, kind: "apply" | "exact", gear: string[], inGame: string[] = []) => ({
    kind, index, differences: [],
    saved: { loadout: { name: `s${index}`, classType: 0, equipped: [] } },
    gear: gear.map(id => ({ instanceId: id, name: id })),
    resolved: { weapons: [] },
    slot: { items: [...gear, ...inGame].map(id => ({ itemInstanceId: id })) },
  }) as unknown as SetSlotPlan;
  const gun = (id: string, where: Partial<LoadoutWeapon> = {}) =>
    ({ instanceId: id, itemHash: 7, name: id, slot: "kinetic", isExotic: false, location: "inventory", characterId: CHAR, ...where }) as LoadoutWeapon;
  const staging = (over: Partial<SetStaging> = {}): SetStaging => ({ moves: [], room: [], reserved: [], left: [], ...over });

  test("a stuck weapon an earlier slot used, once that slot is blocked, is left out of the final restore", () => {
    const plans = [slot(0, "apply", ["W"]), slot(1, "exact", [], ["W"])];
    const out = applyStuck({ plans, staging: staging({ restoreWeapons: [{ id: "W", hash: 7 }] }) },
      new Map([["W", "No room"]]), [gun("W", { location: "vault", characterId: undefined })], CHAR);
    expect(out.plans[0]).toMatchObject({ kind: "blocked", reason: "W — No room" });
    expect(out.plans[1]).toBe(plans[1]);
    expect(out.staging.restoreWeapons).toEqual([]);
    expect(out.staging.warning).toBe("Couldn\x27t move optional weapons for the final slot. No room");
  });

  test.each([
    ["here", { characterId: CHAR }, [{ id: "G", hash: 7 }], undefined],
    ["in the vault", { location: "vault" as const, characterId: undefined }, [], "Couldn\x27t move optional weapons for the final slot. They aren\x27t on this character."],
  ])("when the final slot is blocked, the new final keeps its own inherited weapons that are %s", (_, where, restore, warning) => {
    const plans = [slot(0, "exact", [], ["G"]), slot(1, "apply", ["A"])];
    const out = applyStuck({ plans, staging: staging({ restoreWeapons: [], warning: "old final" }) },
      new Map([["A", "Cannot transfer"]]), [gun("G", where)], CHAR);
    expect(out.plans.map(p => p.kind)).toEqual(["exact", "blocked"]);
    expect(out.staging.restoreWeapons).toEqual(restore);
    expect(out.staging.warning).toBe(warning);
  });

  test("an item no runnable slot uses changes nothing", () => {
    const plans = [slot(0, "apply", ["A"])];
    const before = staging();
    expect(applyStuck({ plans, staging: before }, new Map([["Z", "No room"]]), [], CHAR)).toEqual({ plans, staging: before });
  });
});
