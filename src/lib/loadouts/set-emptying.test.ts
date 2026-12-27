import { beforeEach, describe, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { InGameLoadoutSlot } from "../bungie/ingame-loadouts";
import type { SetRunJob, SlotOutcome } from "./gear-job";

const clearInGameSlots = vi.fn();
const rereadInGameSlots = vi.fn();
vi.mock("./ingame-save", () => ({
  clearInGameSlots: (...args: unknown[]) => clearInGameSlots(...args),
  rereadInGameSlots: (...args: unknown[]) => rereadInGameSlots(...args),
}));
const { confirmDeletions, emptyKeptSlots } = await import("./set-emptying");

const slot = (index: number, change: Partial<InGameLoadoutSlot> = {}): InGameLoadoutSlot =>
  ({ index, nameHash: 1, iconHash: 2, colorHash: 3, items: [], empty: false, ...change });

describe("confirmDeletions", () => {
  test("deletes a loadout only if the read still shows it unchanged", () => {
    const confirmed = [slot(1), slot(2), slot(3), slot(4)];
    const read = { slots: [slot(1), slot(2, { nameHash: 9 }), slot(3, { empty: true })] };
    const { doomed, skipped } = confirmDeletions(confirmed, read);
    expect(doomed).toEqual([slot(1)]);
    expect(skipped).toEqual([
      { index: 2, outcome: { status: "failed", reason: "Its loadout changed, so it wasn't deleted" } },
      { index: 3, outcome: { status: "matched", warnings: [] } },
      { index: 4, outcome: { status: "failed", reason: "Couldn't confirm what's in it, so it wasn't deleted" } },
    ]);
  });

  test("deletes nothing without a read", () => {
    const { doomed, skipped } = confirmDeletions([slot(1)], undefined);
    expect(doomed).toEqual([]);
    expect(skipped[0].outcome).toMatchObject({ status: "failed" });
  });
});

describe("emptyKeptSlots", () => {
  const calls: string[] = [];
  const settled = new Map<number, SlotOutcome>();
  let job: Partial<SetRunJob>;
  const empty = (change: Partial<Parameters<typeof emptyKeptSlots>[0]> = {}) =>
    emptyKeptSlots({
      characterId: "c1",
      emptying: [slot(1), slot(2)],
      incomplete: false,
      since: 1000,
      stepsBefore: 3,
      queryClient: {} as QueryClient,
      actionGap: { wait: async () => void calls.push("gap") },
      stopped: () => false,
      settle: (index, outcome) => void settled.set(index, outcome),
      update: (patch) => { job = { ...job, ...patch }; },
      ...change,
    });

  beforeEach(() => {
    calls.length = 0;
    settled.clear();
    job = { stop: () => {} };
    rereadInGameSlots.mockReset().mockImplementation(async () => {
      calls.push("read");
      return { slots: [slot(1), slot(2)] };
    });
    clearInGameSlots.mockReset().mockImplementation(async ({ indexes, onProgress }) => {
      calls.push("clear");
      expect(job.stop).toBeUndefined();
      indexes.forEach((_: number, i: number) => onProgress(i + 1));
      return { cleared: indexes.length };
    });
  });

  test("waits out Bungie's gap, waits for a read newer than the run, then deletes", async () => {
    expect(await empty()).toEqual({ wrote: true, signedOut: false });
    expect(calls).toEqual(["gap", "read", "clear"]);
    expect(rereadInGameSlots.mock.calls[0].slice(1, 3)).toEqual(["c1", 1000]);
    expect(clearInGameSlots.mock.calls[0][0]).toMatchObject({ characterId: "c1", indexes: [1, 2] });
    expect([...settled.values()]).toEqual([{ status: "emptied" }, { status: "emptied" }]);
    expect(job).toMatchObject({ position: 5, total: 5 });
  });

  test("leaves every loadout alone when the rest of the set failed", async () => {
    expect(await empty({ incomplete: true })).toEqual({ wrote: false, signedOut: false });
    expect(calls).toEqual([]);
    expect([...settled.values()].map((o) => o.status)).toEqual(["failed", "failed"]);
  });

  test("Stop during the read deletes nothing", async () => {
    let stopped = false;
    rereadInGameSlots.mockImplementationOnce(async () => {
      stopped = true;
      return { slots: [slot(1), slot(2)] };
    });
    expect(await empty({ stopped: () => stopped })).toEqual({ wrote: false, signedOut: false });
    expect(clearInGameSlots).not.toHaveBeenCalled();
    expect(settled.size).toBe(0);
  });

  test("reports the slot Bungie refused, and a lost sign-in", async () => {
    clearInGameSlots.mockResolvedValueOnce({ cleared: 0, failure: { index: 1, error: "Bungie said no", reauth: true } });
    expect(await empty()).toEqual({ wrote: true, signedOut: true });
    expect(settled.get(1)).toEqual({ status: "failed", reason: "Bungie said no" });
  });
});
