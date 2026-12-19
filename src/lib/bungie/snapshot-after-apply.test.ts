import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HttpClient } from "bungie-api-ts/http";
import { ApplyCancelledError } from "./equip-server";
import { BungieHttpError } from "./http";
import { LOADOUT_ACTION_GAP_MS, LOADOUT_REAUTH_MESSAGE } from "./ingame-loadouts";

const snapshotLoadout = vi.fn();
vi.mock("bungie-api-ts/destiny2", () => ({
  snapshotLoadout: (...args: unknown[]) => snapshotLoadout(...args),
}));

const { snapshotAfterApply, SNAPSHOT_BUDGET_MS } = await import("./snapshot-after-apply");

const http = {} as HttpClient;
const snapshot = { characterId: "c1", loadoutIndex: 2, nameHash: 1, iconHash: 2, colorHash: 3 };
const okEquip = [{ itemInstanceId: "a", ok: true }];

describe("snapshotAfterApply", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    snapshotLoadout.mockReset();
    snapshotLoadout.mockResolvedValue({});
  });
  afterEach(() => vi.useRealTimers());

  const run = (overrides: Partial<Parameters<typeof snapshotAfterApply>[0]> = {}) =>
    snapshotAfterApply({
      http,
      membershipType: 3,
      snapshot,
      equip: okEquip,
      plugs: [],
      isClosed: () => false,
      confirmStop: async () => false,
      remainingMs: () => 60_000,
      ...overrides,
    });

  test("a retry that times out before sending is a known failure", async () => {
    snapshotLoadout.mockRejectedValueOnce(new BungieHttpError(200, "slow down", 1672));
    const remainingMs = vi.fn().mockReturnValueOnce(60000).mockReturnValueOnce(59000).mockReturnValueOnce(58000).mockReturnValue(0);
    const pending = run({ remainingMs });
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ ok: false, error: "Out of time to save this slot", reauth: false });
    expect(snapshotLoadout).toHaveBeenCalledTimes(1);
  });

  test("waits LOADOUT_ACTION_GAP_MS then snapshots when fully applied", async () => {
    const p = run();
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS - 1);
    expect(snapshotLoadout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: true });
    expect(snapshotLoadout).toHaveBeenCalledWith(http, { ...snapshot, membershipType: 3 });
  });

  test("skips when not fully applied or stream is closed before/after wait", async () => {
    expect(await run({ equip: [{ itemInstanceId: "a", ok: false }] })).toBeUndefined();
    expect(await run({ isClosed: () => true })).toBeUndefined();

    let closed = false;
    const p = run({ isClosed: () => closed });
    closed = true;
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS);
    expect(await p).toBeUndefined();
    expect(snapshotLoadout).not.toHaveBeenCalled();
  });

  test("skips when remaining time is below SNAPSHOT_BUDGET_MS so done still lands", async () => {
    expect(await run({ remainingMs: () => SNAPSHOT_BUDGET_MS - 1 })).toBeUndefined();
    expect(snapshotLoadout).not.toHaveBeenCalled();
  });

  test("throws ApplyCancelledError if cancelled during the pre-snapshot wait", async () => {
    const p = run({ confirmStop: async () => true });
    const assertion = expect(p).rejects.toBeInstanceOf(ApplyCancelledError);
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS);
    await assertion;
    expect(snapshotLoadout).not.toHaveBeenCalled();
  });

  test("maps 401 to reauth and other errors to non-reauth failures", async () => {
    snapshotLoadout.mockRejectedValueOnce(new BungieHttpError(401, "expired"));
    const p1 = run();
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS);
    expect(await p1).toEqual({ ok: false, error: LOADOUT_REAUTH_MESSAGE, reauth: true });

    snapshotLoadout.mockRejectedValueOnce(new Error("In an activity"));
    const p2 = run();
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS);
    expect(await p2).toEqual({ ok: false, error: "In an activity", reauth: false, unknown: true });
  });

  test.each([
    [1663, { error: "raw", code: 1663 }],
    [1634, { error: expect.stringMatching(/during an activity/), code: 1634, blocked: true }],
    [1643, { error: "raw", code: 1643, unknown: true }],
    [undefined, { error: "raw", unknown: true }],
  ])("a 500 with code %s", async (code, expected) => {
    snapshotLoadout.mockRejectedValueOnce(new BungieHttpError(500, "raw", code));
    const pending = run();
    await vi.advanceTimersByTimeAsync(LOADOUT_ACTION_GAP_MS);
    expect(await pending).toEqual({ ok: false, reauth: false, ...expected });
  });
});
