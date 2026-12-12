import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Armory } from "../armory/fetch";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import type { SetCheck, SetCheckState } from "./set-check";
import type { SetSlotPlan } from "./slot-match";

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

vi.mock("./ingame-save", async (original) => ({
  ...await original<typeof import("./ingame-save")>(),
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  isSlotsFreshForSkip: (...args: unknown[]) => isSlotsFreshForSkip(...args),
  InGameLoadoutsError,
}));
vi.mock("./slot-match", () => ({ planSetSlots: (...args: unknown[]) => planSetSlots(...args) }));
// rereadProfile waits between its tries; the waits don't matter here.
vi.mock("../sleep", () => ({ sleep: async () => {} }));

const { checkActivitySet, setCheckView, withCheckDeadline, previewStillHolds } = await import("./set-check");

const set: ActivitySet = { id: "s", name: "Raid", characterId: "c1", classType: 0, slots: [] };
const pageArmory = { characters: [{ id: "c1" }], pieces: [] } as unknown as Armory;
const liveArmory = { characters: [{ id: "c1" }], pieces: [{ instanceId: "new" }] } as unknown as Armory;
const inGame = { stamp: { receivedAt: Date.now(), started: Date.now(), epoch: 0, sequence: 1 }, slots: [], identifiers: {}, mintedAt: 1, serverNow: 1 };
const check = (overrides: Partial<Parameters<typeof checkActivitySet>[0]> = {}) =>
  checkActivitySet({
    queryClient: new QueryClient(),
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

  test("a slower slots read does not age a profile received first", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      fetchInGameLoadouts.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 4000));
        return { ...inGame, serverNow: now + 4000, stamp: { ...inGame.stamp, receivedAt: now + 4000 } };
      });
      const pending = check({ refreshArmory: async () =>
        ({ data: liveArmory, mintedAt: now - 2000, isSuccess: true, error: null }) });
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ ok: true, profileRead: true });
    } finally {
      vi.useRealTimers();
    }
  });

  test("unchanged slots never turn into updates when the same read goes stale", async () => {
    const plans = [{ index: 0, kind: "exact", gear: [] }];
    planSetSlots.mockReturnValue(plans);
    isSlotsFreshForSkip.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(await check()).toMatchObject({ trusted: true, plans });
    expect(await check()).toMatchObject({ trusted: false, staging: undefined, plans: [] });
    expect(await check()).toMatchObject({ trusted: true, plans });
    expect(planSetSlots.mock.calls.map(([arg]) => arg.trustSlots)).toEqual([true, true]);
  });

  test.each(["old", "incomplete"])("an %s profile cannot produce slot verdicts", async (kind) => {
    const result = await check({
      refreshArmory: async () => ({
        data: kind === "old" ? liveArmory : { ...liveArmory, incomplete: true },
        mintedAt: kind === "old" ? -6000 : 1, isSuccess: true, error: null,
      }),
    });
    expect(result).toMatchObject({ trusted: false, profileRead: false, plans: [], staging: undefined });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a failed refresh never plans from the page’s profile", async () => {
    const result = await check({
      refreshArmory: async () => ({ error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ ok: true, armory: pageArmory, profileRead: false, plans: [] });
    expect(planSetSlots).not.toHaveBeenCalled();
  });

  test("a failed refetch's cached profile isn't a read", async () => {
    const result = await check({
      refreshArmory: async () => ({ data: liveArmory, mintedAt: 1, error: new Error("down"), isSuccess: false }),
    });
    expect(result).toMatchObject({ ok: true, armory: pageArmory, profileRead: false, plans: [] });
    expect(planSetSlots).not.toHaveBeenCalled();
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
  const applyPlans = [{ index: 0, kind: "apply" }] as unknown as SetSlotPlan[];
  const exactPlans = [{ index: 0, kind: "exact" }] as unknown as SetSlotPlan[];
  const read = (trusted: boolean, plans: SetSlotPlan[], profileRead = true): SetCheck =>
    ({ ok: true, trusted, plans, profileRead }) as unknown as SetCheck;
  const view = (state: Partial<SetCheckState>) =>
    setCheckView({ checking: false, again: false, failed: false, ...state });

  test("opening checks", () => {
    expect(view({ checking: true })).toEqual({ kind: "checking", checkAgain: false });
  });

  test("stale, then Check again, then fresh: the slots are compared and the offer goes", () => {
    expect(view({ result: read(false, applyPlans) })).toEqual({ kind: "unsure", reason: "slots", checkAgain: true });
    // While Check again runs, its button stays (disabled by "checking").
    expect(view({ checking: true, again: true })).toEqual({ kind: "checking", checkAgain: true });
    expect(view({ again: true, result: read(true, exactPlans) })).toEqual({
      kind: "checked",
      plans: exactPlans,
      checkAgain: false,
    });
  });

  test("stale, then Check again, still stale: the notice and the offer stay", () => {
    expect(view({ again: true, result: read(false, applyPlans) })).toEqual({
      kind: "unsure",
      reason: "slots",
      checkAgain: true,
    });
  });

  test("a failed read offers Check again, unless the session is gone", () => {
    expect(view({ result: { ok: false, error: "Bungie is down", reauth: false } })).toEqual({
      kind: "error",
      error: "Bungie is down",
      checkAgain: true,
    });
    expect(view({ failed: true })).toEqual({ kind: "error", error: "Couldn't check with Bungie", checkAgain: true });
    expect(view({ result: { ok: false, error: "Sign in again", reauth: true } })).toMatchObject({
      kind: "error",
      checkAgain: false,
    });
  });

  test("slots read without the profile", () => {
    expect(view({ result: read(true, exactPlans, false) })).toEqual({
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
      expect(await pending).toEqual({ ok: false, error: "Bungie didn't answer in time", reauth: false });
    } finally {
      vi.useRealTimers();
    }
  });

  test("an answer in time passes through", async () => {
    const answer = { ok: false, error: "x", reauth: true } as const;
    expect(await withCheckDeadline(Promise.resolve(answer), 1000)).toBe(answer);
  });
});

test("two identical item names cannot conceal a different room-making move", () => {
  const withSpare = (key: string) => ({
    ok: true, plans: [], staging: { room: [{ item: { key, name: "Helmet" }, to: { kind: "vault" } }] },
  }) as unknown as Extract<SetCheck, { ok: true }>;
  expect(previewStillHolds(withSpare("a"), withSpare("a"), false)).toBe(true);
  expect(previewStillHolds(withSpare("a"), withSpare("b"), true)).toBe(false);
});
