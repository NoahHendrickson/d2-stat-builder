import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Armory } from "../armory/fetch";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";

const fetchInGameLoadouts = vi.fn();
const isSlotsFreshForSkip = vi.fn();
const planSetSlots = vi.fn();

class InGameLoadoutsError extends Error {
  constructor(
    message: string,
    readonly reauth: boolean,
  ) {
    super(message);
  }
}

vi.mock("./ingame-save", () => ({
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  isSlotsFreshForSkip: (...args: unknown[]) => isSlotsFreshForSkip(...args),
  InGameLoadoutsError,
}));
vi.mock("./slot-match", () => ({ planSetSlots: (...args: unknown[]) => planSetSlots(...args) }));
// rereadProfile waits between its tries; the waits don't matter here.
vi.mock("../sleep", () => ({ sleep: async () => {} }));

const { checkActivitySet, setCheckView } = await import("./set-check");

const set: ActivitySet = { id: "s", name: "Raid", characterId: "c1", classType: 0, slots: [] };
const pageArmory = { characters: [{ id: "c1" }], pieces: [] } as unknown as Armory;
const liveArmory = { characters: [{ id: "c1" }], pieces: [{ instanceId: "new" }] } as unknown as Armory;
const inGame = { slots: [], identifiers: {}, mintedAt: 1, serverNow: 1 };
const check = (overrides: Partial<Parameters<typeof checkActivitySet>[0]> = {}) =>
  checkActivitySet({
    set,
    loadouts: [],
    armory: pageArmory,
    refreshArmory: async () => ({ data: liveArmory, mintedAt: 1, isSuccess: true, error: null }),
    manifest: {} as Manifest,
    ...overrides,
  });

describe("checkActivitySet", () => {
  beforeEach(() => {
    fetchInGameLoadouts.mockReset().mockResolvedValue(inGame);
    isSlotsFreshForSkip.mockReset().mockReturnValue(true);
    planSetSlots.mockReset().mockReturnValue([]);
  });

  test("plans from the profile and slots it just read", async () => {
    const result = await check();
    expect(result).toMatchObject({ ok: true, trusted: true, armory: liveArmory, profileRead: true, inGame });
    expect(planSetSlots.mock.calls[0][0]).toMatchObject({ armory: liveArmory, inGame, trustSlots: true });
  });

  test("a stale slots read, or Re-save all, isn't compared", async () => {
    isSlotsFreshForSkip.mockReturnValue(false);
    expect(await check()).toMatchObject({ ok: true, trusted: false });
    isSlotsFreshForSkip.mockReturnValue(true);
    expect(await check({ forceAll: true })).toMatchObject({ ok: true, trusted: false });
    expect(planSetSlots.mock.calls.map(([arg]) => arg.trustSlots)).toEqual([false, false]);
  });

  test("falls back to the page's profile when Bungie's can't be read", async () => {
    const result = await check({
      refreshArmory: async () => ({ error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ ok: true, armory: pageArmory, profileRead: false });
  });

  test("a failed refetch's cached profile isn't a read", async () => {
    const result = await check({
      refreshArmory: async () => ({ data: liveArmory, mintedAt: 1, error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ ok: true, armory: pageArmory, profileRead: false });
  });

  test("a failed slots read says why, and whether to sign in again", async () => {
    fetchInGameLoadouts.mockRejectedValue(new InGameLoadoutsError("Bungie needs you to sign in again", true));
    expect(await check()).toEqual({ ok: false, error: "Bungie needs you to sign in again", reauth: true });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a set whose character is gone", async () => {
    const result = await check({
      refreshArmory: async () => ({ data: { ...liveArmory, characters: [] }, mintedAt: 1, isSuccess: true, error: null }),
    });
    expect(result).toEqual({ ok: false, error: "Its character is no longer on your account", reauth: false });
  });
});

describe("setCheckView: the Apply dialog's check", () => {
  const plans = [{ index: 0, kind: "exact" }];
  beforeEach(() => {
    fetchInGameLoadouts.mockReset().mockResolvedValue(inGame);
    isSlotsFreshForSkip.mockReset();
    planSetSlots.mockReset().mockImplementation(({ trustSlots }) => (trustSlots ? plans : [{ index: 0, kind: "apply" }]));
  });

  test("opening checks, and Apply waits for it", () => {
    expect(setCheckView({ checking: true, again: false, failed: false })).toEqual({
      notice: "checking",
      checkAgain: false,
      canApply: false,
    });
  });

  test("stale, then Check again, then fresh: the slots are compared and the offer goes", async () => {
    isSlotsFreshForSkip.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const stale = await check();
    expect(setCheckView({ checking: false, again: false, result: stale, failed: false })).toMatchObject({
      notice: "stale",
      plans: [{ kind: "apply" }],
      checkAgain: true,
      canApply: true,
    });
    // Check again runs: the button stays (disabled by `checking`) and Apply can't start.
    expect(setCheckView({ checking: true, again: true, failed: false })).toEqual({
      notice: "checking",
      checkAgain: true,
      canApply: false,
    });
    const fresh = await check();
    expect(setCheckView({ checking: false, again: true, result: fresh, failed: false })).toEqual({
      notice: "checked",
      plans,
      checkAgain: false,
      canApply: true,
    });
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
  });

  test("stale, then Check again, still stale: the notice and the offer stay", async () => {
    isSlotsFreshForSkip.mockReturnValue(false);
    const first = await check();
    expect(setCheckView({ checking: false, again: false, result: first, failed: false })).toMatchObject({
      notice: "stale",
      checkAgain: true,
    });
    const again = await check();
    expect(setCheckView({ checking: false, again: true, result: again, failed: false })).toMatchObject({
      notice: "stale",
      plans: [{ kind: "apply" }],
      checkAgain: true,
      canApply: true,
    });
  });

  test("a failed check says why and offers no Check again", async () => {
    fetchInGameLoadouts.mockRejectedValue(new InGameLoadoutsError("Bungie is down", false));
    expect(setCheckView({ checking: false, again: true, result: await check(), failed: false })).toEqual({
      notice: "error",
      error: "Bungie is down",
      checkAgain: false,
      canApply: true,
    });
    expect(setCheckView({ checking: false, again: false, failed: true })).toMatchObject({
      notice: "error",
      error: "Couldn't check with Bungie",
    });
  });

  test("slots read without the profile", async () => {
    isSlotsFreshForSkip.mockReturnValue(true);
    const result = await check({ refreshArmory: async () => ({ error: new Error("down"), isSuccess: false }) });
    expect(setCheckView({ checking: false, again: false, result, failed: false })).toMatchObject({
      notice: "no-profile",
      checkAgain: false,
    });
  });
});
