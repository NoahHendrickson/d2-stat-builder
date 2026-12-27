import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { NOT_TRANSFERRABLE } from "../bungie/item-state";
import { BUCKETS } from "../inventory/buckets";
import type { ManagerInventory } from "../inventory/build";
import { applySteps } from "../inventory/moves";
import type { Armory } from "../armory/fetch";
import { ARMOR_SLOTS } from "../armory/stats";
import type { Manifest } from "../manifest/load";
import { withSlotMoved, type ActivitySet } from "./activity-sets";
import type { SetSlotPlan, SlotMatchKind } from "./slot-match";
import type { SetRunJob } from "./gear-job";
import type { SavedLoadout } from "./types";

const applySavedLoadout = vi.fn();
const fetchInGameLoadouts = vi.fn();
const settleSnapshot = vi.fn();
const relabelInGameSlot = vi.fn();
const equipInGameSlot = vi.fn();
const clearInGameSlots = vi.fn();
const rereadInGameSlots = vi.fn();
const isSlotsFreshForSkip = vi.fn();
const recordSlotWrite = vi.fn();
const slotSnapshotLanded = vi.fn();
const holdSlotsSettling = vi.fn();
const handleSessionExpired = vi.fn();
const planSetSlots = vi.fn<(...args: unknown[]) => SetSlotPlan[]>();
const offCharacterItem = vi.fn();
const orderSlots = vi.fn();
const toastMock = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };

/** The run's latest progress, Stop included. */
let live: Partial<SetRunJob> = {};
vi.mock("./gear-job", async (original) => {
  const real = await original<typeof import("./gear-job")>();
  return {
    ...real,
    runGearJob: (job: SetRunJob, work: (update: (patch: Partial<SetRunJob>) => void) => Promise<unknown>) =>
      real.runGearJob(job, (update) => work((patch) => {
        live = { ...live, ...patch };
        update(patch);
      })),
  };
});
vi.mock("../sleep", () => ({ sleep: async () => {} }));
vi.mock("./apply-client", () => ({
  applySavedLoadout: (...args: unknown[]) => applySavedLoadout(...args),
}));
vi.mock("./compile-loadout", async original => ({
  ...await original<typeof import("./compile-loadout")>(),
  compileLoadout: () => ({ targets: { items: [], costs: {} }, gearIds: new Set() }),
}));
vi.mock("./ingame-save", async (original) => ({
  ...await original<typeof import("./ingame-save")>(),
  createLoadoutActionGap: () => ({ wait: async () => {}, mark: () => {} }),
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  fullyApplied: (o: { equip?: { ok: boolean }[]; plugs?: { ok: boolean }[] }) =>
    (o.equip ?? []).every((r) => r.ok) && (o.plugs ?? []).every((r) => r.ok),
  settleSnapshot: (...args: unknown[]) => settleSnapshot(...args),
  relabelInGameSlot: (...args: unknown[]) => relabelInGameSlot(...args),
  equipInGameSlot: (...args: unknown[]) => equipInGameSlot(...args),
  clearInGameSlots: (...args: unknown[]) => clearInGameSlots(...args),
  rereadInGameSlots: (...args: unknown[]) => rereadInGameSlots(...args),
  isSlotsFreshForSkip: (...args: unknown[]) => isSlotsFreshForSkip(...args),
  recordSlotWrite: (...args: unknown[]) => recordSlotWrite(...args),
  slotSnapshotLanded: (...args: unknown[]) => slotSnapshotLanded(...args),
  holdSlotsSettling: (...args: unknown[]) => holdSlotsSettling(...args),
  InGameLoadoutsError: class extends Error {},
}));
vi.mock("./set-verification", () => ({
  wearing: vi.fn(() => false),
  safeWholeSlot: () => true,
  verifySet: async (...args: unknown[]) => {
    if (args[7]) await (args[6] as () => Promise<unknown>)();
    return { differences: [], worn: true, slotReads: 2, wearReads: 1 };
  },
}));
vi.mock("./slot-match", () => ({
  planSetSlots: (...args: unknown[]) => planSetSlots(...args),
  offCharacterItem: (...args: unknown[]) => offCharacterItem(...args),
}));
vi.mock("./slot-order", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./slot-order")>()),
  orderSlots: (...args: unknown[]) => orderSlots(...args),
}));
vi.mock("./resolve", () => ({ resolveLoadout: () => ({ actionable: true, armor: [], weapons: [] }) }));
vi.mock("@/lib/toast", () => ({ toast: toastMock }));
vi.mock("@/lib/auth/sign-out", () => ({
  handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args),
}));

const manager = await import("../inventory/use-inventory");
const queue = await import("../inventory/move-queue");
const { runActivitySet } = await import("./activity-set-run");
const { checkActivitySet, previewStillHolds, setCheckView } = await import("./set-check");
const { wearing } = await import("./set-verification");

const CHAR = "c1";
const lagging = {
  characters: [{ id: CHAR, subclassItems: [] }],
  pieces: [
    {
      instanceId: "boots",
      itemHash: 1,
      slot: "legs",
      location: "vault",
      armorSockets: [{ index: 0, kind: "general", category: "enhancements.v2_general", plugHash: 10 }],
      energy: { capacity: 10, used: 1 },
    },
  ],
  weapons: [],
} as unknown as Armory;
const set: ActivitySet = {
  id: "s",
  name: "Raid",
  characterId: CHAR,
  classType: 0,
  slots: [
    { index: 0, loadoutId: "a" },
    { index: 1, loadoutId: "b" },
  ],
};
const loadouts = ["a", "b", "c"].map((id) => ({ id, loadout: { name: id } })) as unknown as SavedLoadout[];

const defaultInGame = () => ({
  stamp: { started: Date.now(), receivedAt: Date.now(), epoch: 0, sequence: 1 },
  slots: [0, 1, 2].map((index) => ({ index, nameHash: 1, iconHash: 2, colorHash: 3, items: [], empty: false })),
  identifiers: { names: [{ hash: 1, name: "A" }], icons: [{ hash: 2, path: "" }], colors: [{ hash: 3, path: "" }] },
  mintedAt: Date.now(),
  serverNow: Date.now(),
});

function planFor(kinds: SlotMatchKind[], targetSet: ActivitySet = set): SetSlotPlan[] {
  return targetSet.slots.map((s, i) => ({
    kind: kinds[i] ?? "apply",
    index: s.index,
    slot: { index: s.index, nameHash: 1, iconHash: 2, colorHash: 3, items: [], empty: false },
    saved: loadouts.find((l) => l.id === s.loadoutId)!,
    identifiers: { nameHash: 1, iconHash: 2, colorHash: 3 },
    resolved: { actionable: true, armor: [], weapons: [] } as never,
    gear: [],
    compiled: { equipArmor: [], targets: { items: [], costs: {} }, gearIds: new Set() } as never,
    differences: [],
  }));
}

describe("runActivitySet", () => {
  beforeEach(() => {
    applySavedLoadout.mockReset();
    fetchInGameLoadouts.mockReset();
    settleSnapshot.mockReset();
    relabelInGameSlot.mockReset();
    equipInGameSlot.mockReset();
    clearInGameSlots.mockReset();
    rereadInGameSlots.mockReset();
    isSlotsFreshForSkip.mockReset();
    recordSlotWrite.mockReset();
    slotSnapshotLanded.mockReset();
    holdSlotsSettling.mockReset();
    handleSessionExpired.mockReset();
    planSetSlots.mockReset();
    offCharacterItem.mockReset();
    orderSlots.mockReset();
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.error.mockReset();

    fetchInGameLoadouts.mockResolvedValue(defaultInGame());
    settleSnapshot.mockImplementation(async (o: { snapshot?: unknown }) => o.snapshot ?? { ok: true });
    relabelInGameSlot.mockResolvedValue({ ok: true });
    equipInGameSlot.mockResolvedValue({ ok: true });
    isSlotsFreshForSkip.mockReturnValue(true);
    holdSlotsSettling.mockReturnValue(vi.fn());
    offCharacterItem.mockReturnValue(undefined);
    orderSlots.mockImplementation((entries: { item: unknown }[]) => entries.map((e) => e.item));
    planSetSlots.mockImplementation((arg: unknown) => {
      const { set: s } = arg as { set: ActivitySet };
      return planFor(s.slots.map(() => "apply"), s);
    });
    applySavedLoadout.mockResolvedValue({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      items: { boots: { sockets: [{ plugHash: 99 }], energy: { capacity: 10, used: 3 } } },
      snapshot: { ok: true },
    });
  });

  test("a live mod warning identifies the saved slot without counting it as failed", async () => {
    const plans = planFor(["apply", "apply"]);
    const first = plans[0];
    if (first.kind === "blocked") throw new Error(first.reason);
    first.compiled.equipArmor = [{ ...lagging.pieces[0], name: "Rain of Fire" }];
    planSetSlots.mockReturnValue(plans);
    applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], snapshot: { ok: true },
      plan: { assigned: { boots: { 0: 10 } } }, items: { boots: { sockets: [{ plugHash: 10, isEnabled: false }] } } });
    await runActivitySet({ set, loadouts, armory: lagging, manifest: { def: () => undefined } as unknown as Manifest,
      queryClient: new QueryClient(), forceAll: false,
      refreshArmory: async () => ({ isSuccess: true, data: lagging, mintedAt: Date.now(), error: null }) });
    expect(toastMock.warning).toHaveBeenCalledWith("Raid saved in-game", expect.stringContaining("2 slots updated. Slot 1: Rain of Fire"));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  test("reuses a fresh preview and does no work when already wearing the matching last slot", async () => {
    planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
    vi.mocked(wearing).mockReturnValueOnce(true);
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const args = { set, loadouts, armory: lagging, refreshArmory, manifest: {} as Manifest, queryClient: new QueryClient() };
    const preview = await checkActivitySet(args);
    await runActivitySet({ ...args, preview: { ...preview }, forceAll: false });
    expect(refreshArmory).toHaveBeenCalledOnce();
    expect(fetchInGameLoadouts).toHaveBeenCalledOnce();
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(equipInGameSlot).not.toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledOnce();
  });

  test("does not expand a previewed match into an overwrite", async () => {
    planSetSlots.mockReturnValueOnce(planFor(["exact", "exact"]));
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const args = { set, loadouts, armory: lagging, refreshArmory, manifest: {} as Manifest, queryClient: new QueryClient() };
    const preview = await checkActivitySet(args);
    await runActivitySet({ ...args, armory: { ...lagging }, preview, forceAll: false });
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(equipInGameSlot).not.toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledOnce();
  });

  describe("slots kept empty", () => {
    // Slot 3 holds a loadout in-game; slot 4 is already empty.
    const emptying: ActivitySet = { ...set, emptySlots: [2, 3] };
    const inGame = (slot3 = {}) => {
      const read = defaultInGame();
      const empty = { ...read.slots[0], index: 3, empty: true };
      return { ...read, slots: [...read.slots.map((s) => (s.index === 2 ? { ...s, ...slot3 } : s)), empty] };
    };
    const args = async () => {
      const request = baseArgs();
      return { ...request, preview: await checkActivitySet(request) };
    };
    const baseArgs = () => ({
      set: emptying, loadouts, armory: lagging, manifest: {} as Manifest, queryClient: new QueryClient(), forceAll: false,
      refreshArmory: async () => ({ isSuccess: true, data: lagging, mintedAt: Date.now(), error: null }),
    });
    beforeEach(() => {
      live = {};
      fetchInGameLoadouts.mockResolvedValue(inGame());
      rereadInGameSlots.mockImplementation(async () => inGame());
      clearInGameSlots.mockImplementation(async ({ indexes, onProgress }) => {
        indexes.forEach((_: number, i: number) => onProgress(i + 1));
        return { cleared: indexes.length };
      });
    });

    test("deletes only what's in them, after the loadouts are saved", async () => {
      clearInGameSlots.mockImplementationOnce(async ({ onProgress }) => {
        expect(applySavedLoadout).toHaveBeenCalledTimes(2);
        onProgress(1);
        return { cleared: 1 };
      });
      expect(await runActivitySet(await args())).toBe(true);
      expect(clearInGameSlots).toHaveBeenCalledOnce();
      expect(clearInGameSlots.mock.calls[0][0]).toMatchObject({ characterId: CHAR, indexes: [2] });
      expect(toastMock.success).toHaveBeenCalledWith("Raid saved in-game", "2 slots updated, 1 emptied, 1 already matched");
    });

    test("still deletes when every loadout already matches", async () => {
      planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
      vi.mocked(wearing).mockReturnValueOnce(true);
      expect(await runActivitySet(await args())).toBe(true);
      expect(applySavedLoadout).not.toHaveBeenCalled();
      expect(toastMock.success).toHaveBeenCalledWith("Raid saved in-game", "1 emptied, 3 already matched");
    });

    test("a run that stops early deletes nothing", async () => {
      applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], unknown: true });
      await runActivitySet(await args());
      expect(clearInGameSlots).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    test("says which slot couldn't be emptied", async () => {
      clearInGameSlots.mockResolvedValueOnce({ cleared: 0, failure: { index: 2, error: "Bungie said no", reauth: false } });
      await runActivitySet(await args());
      expect(toastMock.warning).toHaveBeenCalledWith("Raid: 3 of 4 slots ready", expect.stringContaining("Slot 3: Bungie said no"));
    });

    test("a slot that failed keeps every loadout from being deleted", async () => {
      applySavedLoadout.mockResolvedValueOnce({ plan: {}, equip: [], plugs: [], inPlace: [], items: {}, snapshot: { ok: false, error: "Bungie said no" } });
      await runActivitySet(await args());
      expect(applySavedLoadout).toHaveBeenCalledTimes(2);
      expect(clearInGameSlots).not.toHaveBeenCalled();
      expect(toastMock.warning).toHaveBeenCalledWith("Raid: 2 of 4 slots ready", expect.stringContaining("Slot 3: Not deleted"));
    });

    test("so does a final equip that failed", async () => {
      planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
      equipInGameSlot.mockResolvedValueOnce({ ok: false, error: "Bungie said no" });
      await runActivitySet(await args());
      expect(equipInGameSlot).toHaveBeenCalledOnce();
      expect(clearInGameSlots).not.toHaveBeenCalled();
    });

    test("Cancel pressed too late to stop the final equip still stops the deletes", async () => {
      planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
      offCharacterItem.mockReturnValue("boots");
      applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], cancelRequested: true });
      await runActivitySet(await args());
      expect(clearInGameSlots).not.toHaveBeenCalled();
      // The equip itself worked, so only the delete is missing.
      expect(toastMock.warning).toHaveBeenCalledWith("Raid: 3 of 4 slots ready", "3 already matched. Stopped before 1 more");
    });

    test("cancelling the final equip deletes nothing", async () => {
      planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
      offCharacterItem.mockReturnValue("boots");
      applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], cancelled: true });
      await runActivitySet(await args());
      expect(applySavedLoadout).toHaveBeenCalledOnce();
      expect(clearInGameSlots).not.toHaveBeenCalled();
    });

    test("Stop still works while the set is verified", async () => {
      const request = await args();
      const refresh = request.refreshArmory;
      await runActivitySet({ ...request, refreshArmory: async () => {
        if (live.phase?.startsWith("Verifying")) {
          expect(live.stopLabel).toBe("Skip deleting");
          live.stop?.();
        }
        return refresh();
      } });
      expect(applySavedLoadout).toHaveBeenCalledTimes(2);
      expect(clearInGameSlots).not.toHaveBeenCalled();
    });

    test("a loadout the preview didn't name needs a new preview", async () => {
      planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
      const request = baseArgs();
      for (const before of [{ empty: true }, { nameHash: 9 }]) {
        fetchInGameLoadouts.mockResolvedValueOnce(inGame(before));
        const preview = await checkActivitySet(request);
        await runActivitySet({ ...request, armory: { ...lagging }, preview });
      }
      expect(clearInGameSlots).not.toHaveBeenCalled();
      expect(toastMock.warning).toHaveBeenCalledTimes(2);
      expect(toastMock.warning).toHaveBeenCalledWith("Check the set again", expect.any(String));
    });
  });

  test("losing a stream prevents even a matching final equip", async () => {
    planSetSlots.mockReturnValue(planFor(["apply", "exact"]));
    applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], unknown: true });
    await runActivitySet({ set, loadouts, armory: lagging, manifest: {} as Manifest, queryClient: new QueryClient(),
      forceAll: false, refreshArmory: async () => ({ isSuccess: true, data: lagging, mintedAt: Date.now(), error: null }) });
    expect(equipInGameSlot).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  test("late cancellation without a snapshot receipt never starts a fallback save", async () => {
    applySavedLoadout.mockResolvedValueOnce({ equip: [], plugs: [], cancelRequested: true });
    await runActivitySet({ set, loadouts, armory: lagging, manifest: {} as Manifest, queryClient: new QueryClient(),
      forceAll: false, refreshArmory: async () => ({ isSuccess: true, data: lagging, mintedAt: Date.now(), error: null }) });
    expect(applySavedLoadout).toHaveBeenCalledOnce();
    expect(settleSnapshot).not.toHaveBeenCalled();
    expect(slotSnapshotLanded).not.toHaveBeenCalled();
  });

  test("plans each loadout from where the last one left gear and sockets and updates the slot cache per slot", async () => {
    const release = vi.fn();
    holdSlotsSettling.mockReturnValue(release);
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const wrote = await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(wrote).toBe(true);
    expect(holdSlotsSettling).toHaveBeenCalledWith(CHAR);
    expect(release).toHaveBeenCalledTimes(1);
    expect(slotSnapshotLanded).toHaveBeenCalledTimes(2);
    expect((slotSnapshotLanded.mock.calls[0][0] as { pieces: Armory["pieces"] }).pieces[0]).toMatchObject({
      location: "equipped",
      characterId: CHAR,
      energy: { capacity: 10, used: 3 },
    });
    const pieceAt = (call: number) =>
      (applySavedLoadout.mock.calls[call][0] as { armory: Armory["pieces"] }).armory[0];
    expect(pieceAt(0)).toMatchObject({ location: "vault" });
    expect(pieceAt(1)).toMatchObject({
      location: "equipped",
      characterId: CHAR,
      energy: { capacity: 10, used: 3 },
    });
    expect(pieceAt(1).armorSockets?.[0].plugHash).toBe(99);
    expect(refreshArmory).toHaveBeenCalledTimes(2);
  });

  test("hands each slot the sockets Bungie confirmed earlier in the run, even after a slot fails", async () => {
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    applySavedLoadout.mockResolvedValueOnce({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [{ itemInstanceId: "boots", socketIndex: 1, plugItemHash: 7, ok: false, message: "No room" }],
      inPlace: [],
      items: {
        boots: { sockets: [{ plugHash: 99 }], energy: { capacity: 10, used: 3 }, confirmed: true },
        helmet: { sockets: [{ plugHash: 5 }] },
      },
    });
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(2);
    const arg = (call: number) =>
      applySavedLoadout.mock.calls[call][0] as { known: ReadonlyMap<string, unknown>; armory: Armory["pieces"] };
    expect(arg(0).known.size).toBe(0);
    // The failed slot re-read the profile; Bungie's answers still win over it.
    expect([...arg(1).known.keys()]).toEqual(["boots"]);
    expect(arg(1).armory[0].armorSockets?.[0].plugHash).toBe(99);
    expect(arg(1).armory[0]).toMatchObject({ energy: { capacity: 10, used: 3 } });
  });

  test("a slot that ends without reporting its items stops all remaining writes", async () => {
    const three: ActivitySet = {
      ...set,
      slots: [
        { index: 0, loadoutId: "a" },
        { index: 1, loadoutId: "b" },
        { index: 2, loadoutId: "c" },
      ],
    };
    planSetSlots.mockReturnValue(planFor(["apply", "apply", "apply"], three));
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    applySavedLoadout.mockResolvedValueOnce({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      items: { boots: { sockets: [{ plugHash: 99 }], energy: { capacity: 10, used: 3 }, confirmed: true } },
      snapshot: { ok: true },
    });
    // The server's stream ended with an error mid-plug: no items, so boots may have changed.
    applySavedLoadout.mockResolvedValueOnce(null);
    await runActivitySet({
      set: three,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(2);
    const knownAt = (call: number) =>
      [...(applySavedLoadout.mock.calls[call][0] as { known: ReadonlyMap<string, unknown> }).known.keys()];
    expect(knownAt(1)).toEqual(["boots"]);
    expect(equipInGameSlot).not.toHaveBeenCalled();
  });

  test("records aggregate set timings, including restore and verification, without the set name", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      planSetSlots.mockReturnValue(planFor(["apply", "exact"]));
      equipInGameSlot.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(1800);
        return { ok: true };
      });
      // Keep the shared character's accepted inventory timestamp on the real clock.
      const mintedAt = Date.now();
      const refreshArmory = async () => {
        vi.advanceTimersByTime(400);
        return { data: lagging, mintedAt, isSuccess: true, error: null };
      };
      await runActivitySet({ set, loadouts, armory: lagging, refreshArmory, manifest: {} as Manifest,
        queryClient: new QueryClient(), forceAll: false });
      const line = log.mock.calls[0][0] as string;
      expect(line).not.toContain(set.name);
      expect(JSON.parse(line.slice("[activity-set-apply] ".length))).toMatchObject({
        updated: 1, matched: 1, checkMs: 400, restoreMs: 1800, verifyMs: 400, slotReads: 2, wearReads: 1,
      });
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  test("skips exact slots, relabels label-only slots, and equips the skipped last slot at the end", async () => {
    const three: ActivitySet = {
      ...set,
      slots: [
        { index: 0, loadoutId: "a" },
        { index: 1, loadoutId: "b" },
        { index: 2, loadoutId: "c" },
      ],
    };
    planSetSlots.mockReturnValue(planFor(["apply", "relabel-only", "exact"], three));
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const wrote = await runActivitySet({
      set: three,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(wrote).toBe(true);
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(relabelInGameSlot).toHaveBeenCalledTimes(1);
    expect(slotSnapshotLanded).toHaveBeenCalledTimes(1);
    expect(equipInGameSlot).toHaveBeenCalledWith(CHAR, 2);
  });

  test.each([
    { name: "both swapped slots are re-applied", kinds: ["apply", "exact", "apply"], applied: ["c", "a"], equipped: [] },
    { name: "the game already holds the new order", kinds: ["exact", "exact", "exact"], applied: [], equipped: [[CHAR, 2]] },
  ] as const)("after a reorder, ends wearing the loadout now in the last slot: $name", async ({ kinds, applied, equipped }) => {
    const three: ActivitySet = { ...set, slots: ["a", "b", "c"].map((loadoutId, index) => ({ index, loadoutId })) };
    const reordered = withSlotMoved(three, 0, 2, () => undefined);
    planSetSlots.mockReturnValue(planFor([...kinds], reordered));
    await runActivitySet({
      set: reordered,
      loadouts,
      armory: lagging,
      refreshArmory: vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null })) as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(applySavedLoadout.mock.calls.map(([arg]) => (arg as { saved: SavedLoadout }).saved.id)).toEqual(applied);
    expect(equipInGameSlot.mock.calls).toEqual(equipped);
  });

  test("stops before the next slot when Cancel was pressed late (cancelRequested) during snapshot", async () => {
    applySavedLoadout.mockResolvedValueOnce({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      snapshot: { ok: true },
      cancelRequested: true,
    });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(toastMock.warning).toHaveBeenCalledWith(
      "Raid: 1 of 2 slots ready",
      expect.stringContaining("Stopped before 1 more"),
    );
  });

  test("Re-save all bypasses matching, but a stale read alone never authorizes writes", async () => {
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: true,
    });
    expect(planSetSlots.mock.calls[0][0]).toMatchObject({ forceAll: true });

    planSetSlots.mockClear();
    applySavedLoadout.mockClear();
    equipInGameSlot.mockClear();
    isSlotsFreshForSkip.mockReturnValue(false);
    for (const forceAll of [false, true]) {
      await runActivitySet({
        set, loadouts, armory: lagging, refreshArmory, manifest: {} as Manifest,
        queryClient: new QueryClient(), forceAll,
      });
    }
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(equipInGameSlot).not.toHaveBeenCalled();
  });

  const runArgs = () => ({
    set, loadouts, armory: lagging, manifest: {} as Manifest, queryClient: new QueryClient(), forceAll: false,
    refreshArmory: async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }),
  });

  test("shared armor reuses the current mods first and keeps each destination and final slot", async () => {
    const actual = await vi.importActual<typeof import("./slot-order")>("./slot-order");
    orderSlots.mockImplementation(actual.orderSlots);
    const pieces = ARMOR_SLOTS.map(slot => ({
      ...lagging.pieces[0], slot, instanceId: slot, characterId: CHAR, location: "equipped" as const,
    }));
    const armory = { ...lagging, pieces };
    const three = { ...set, slots: [...set.slots, { index: 2, loadoutId: "c" }] };
    const plans = planFor(["apply", "apply", "apply"], three).map((plan, i) => {
      if (plan.kind === "blocked") throw Error(plan.reason);
      const plug = [11, 10, 11][i];
      plan.gear = pieces;
      plan.compiled.equipArmor = pieces;
      plan.compiled.gearIds = new Set(pieces.map(p => p.instanceId));
      plan.compiled.targets.items = pieces.map(({ instanceId }) => ({
        kind: "armor", itemInstanceId: instanceId, sockets: [{ index: 0, current: 10, plug }],
      }));
      plan.saved = { ...plan.saved, modPlacement: Object.fromEntries(pieces.map(p => [p.instanceId, { 0: plug }])) };
      return plan;
    });
    planSetSlots.mockReturnValue(plans);
    await runActivitySet({ ...runArgs(), set: three, armory,
      refreshArmory: async () => ({ data: armory, mintedAt: Date.now(), isSuccess: true, error: null }) });
    expect(orderSlots.mock.calls[0][2]).toBe(2);
    expect(applySavedLoadout.mock.calls.map(([arg]) => [arg.saved.id, arg.snapshot.loadoutIndex]))
      .toEqual([["b", 1], ["a", 0], ["c", 2]]);
  });

  describe("vault rotation", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    /** Eight fillers crowd the legs slot: locked ones leave only when rotating can't help, stuck ones never. */
    function crowded(kinds: SlotMatchKind[] = ["apply", "apply", "exact"], fillers: "locked" | "stuck" = "locked") {
      const pieces = ["first", "next", "final"].map((instanceId, i) => ({
        ...lagging.pieces[0], instanceId, name: instanceId, characterId: i < 2 ? CHAR : undefined,
        location: (["equipped", "inventory", "vault"] as const)[i],
      }));
      const armory = { ...lagging, pieces };
      const set3 = { ...set, slots: [...set.slots, { index: 2, loadoutId: "c" }] };
      const plans = planFor(kinds, set3);
      plans.forEach((plan, i) => {
        if (plan.kind === "blocked") throw Error();
        plan.gear = [pieces[i]];
        plan.compiled.equipArmor = [pieces[i]];
      });
      planSetSlots.mockReturnValue(plans);
      const item = (key: string, filler = false) => ({
        key, instanceId: key, name: key, locked: filler && fillers === "locked", bucketHash: BUCKETS.legs, classType: 0,
        tierType: 5, transferStatus: filler && fillers === "stuck" ? NOT_TRANSFERRABLE : 0,
      });
      const first = item("first");
      const inventory = {
        characters: [{ id: CHAR, classType: 0, equipped: { [BUCKETS.legs]: first }, postmaster: [],
          inventory: { [BUCKETS.legs]: [item("next"), ...Array.from({ length: 8 }, (_, i) => item(String(i), true))] } }],
        vault: { [BUCKETS.legs]: [item("final")] }, vaultCount: 1, vaultCapacity: 700, account: {},
      } as unknown as ManagerInventory;
      vi.spyOn(manager, "peekInventory").mockReturnValue({ inventory, membershipId: "1" });
      const moves = vi.spyOn(queue, "requestMoves").mockResolvedValue({ ok: true });
      applySavedLoadout.mockImplementation(async ({ stagedGear }) => ({
        equip: [{ itemInstanceId: stagedGear[0], ok: true }], plugs: [], snapshot: { ok: true },
      }));
      const mintedAt = Date.now();
      const args = { ...runArgs(), set: set3, armory,
        refreshArmory: async () => ({ data: armory, mintedAt, isSuccess: true, error: null }) };
      return { args, moves, inventory };
    }

    test("waits for successful snapshots, moves the finished copy, then equips the matched final", async () => {
      const { args, moves } = crowded();
      await runActivitySet({ ...args, preview: await checkActivitySet(args) });
      expect(orderSlots).not.toHaveBeenCalled();
      expect(applySavedLoadout.mock.calls.map(([r]) => r.snapshot.loadoutIndex)).toEqual([0, 1]);
      expect(moves.mock.calls.map(([steps]) => steps[0].item.key)).toEqual(["first", "final"]);
      expect(moves.mock.invocationCallOrder[0]).toBeGreaterThan(slotSnapshotLanded.mock.invocationCallOrder[1]);
      expect(equipInGameSlot).toHaveBeenCalledWith(CHAR, 2);
      expect(toastMock.success).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("Sent to vault: first"));
    });

    test("worn armor nothing can replace blocks only its own slot", async () => {
      const { args, moves, inventory } = crowded(["apply", "apply", "apply"]);
      Object.assign(args.armory.pieces[2], { location: "equipped", characterId: "other" });
      inventory.characters[0].inventory[BUCKETS.legs].splice(1);
      inventory.characters.push({ ...inventory.characters[0], id: "other", inventory: {},
        equipped: { [BUCKETS.legs]: inventory.vault[BUCKETS.legs][0] } });
      inventory.vault = {};
      const preview = await checkActivitySet(args);
      if (preview.kind !== "checked") throw Error();
      expect(setCheckView({ result: preview, checking: false, again: false, failed: false }).applyBlocker).toBeUndefined();
      expect(preview.plans[2]).toMatchObject({ kind: "blocked", index: 2, reason: "final — Nothing else to equip in that slot on your Titan" });
      applySavedLoadout.mockResolvedValue({ equip: [], plugs: [], snapshot: { ok: true } });
      await runActivitySet({ ...args, preview });
      expect(moves).not.toHaveBeenCalled();
      expect(applySavedLoadout.mock.calls.map(([r]) => r.snapshot.loadoutIndex)).toEqual([0, 1]);
    });

    test.each([undefined, "blocked", "unknown"] as const)("a move that fails stops the set only when Bungie would refuse the next, or its answer was lost (%s)", async flag => {
      const { args, moves, inventory } = crowded(["apply", "apply", "apply"]);
      inventory.characters[0].inventory[BUCKETS.legs].splice(1);
      moves.mockResolvedValue({ ok: false, title: "Couldn't move final", message: "Bungie said no", done: 0, ...(flag ? { [flag]: true } : {}) });
      applySavedLoadout.mockResolvedValue({ equip: [], plugs: [], snapshot: { ok: true } });
      await runActivitySet({ ...args, preview: await checkActivitySet(args) });
      expect(moves).toHaveBeenCalledTimes(1);
      if (flag) {
        expect(applySavedLoadout).not.toHaveBeenCalled();
        expect(toastMock.warning).toHaveBeenCalledWith("Stopped before saving slots", expect.stringContaining("Bungie said no"));
        return;
      }
      expect(applySavedLoadout.mock.calls.map(([r]) => r.snapshot.loadoutIndex)).toEqual([0, 1]);
      expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("2 of 3"), expect.stringContaining("Slot 3: final — Bungie said no"));
    });

    test("Re-save all can free a slot Apply skips, but only as previewed", async () => {
      const { args, inventory } = crowded(["exact", "exact", "exact"], "stuck");
      Object.assign(args.armory.pieces[2], { location: "equipped", characterId: "other" });
      const [final] = inventory.vault[BUCKETS.legs];
      inventory.characters.push({ ...inventory.characters[0], id: "other", equipped: { [BUCKETS.legs]: final },
        inventory: { [BUCKETS.legs]: [{ ...final, key: "spare", instanceId: "spare" }] } });
      inventory.vault = {};
      inventory.vaultCount = 0;
      const preview = await checkActivitySet(args);
      if (preview.kind !== "checked") throw Error();
      expect(preview.plans.map(p => p.kind)).toEqual(["exact", "exact", "blocked"]);
      expect(preview.resave?.plans.map(p => p.kind)).toEqual(["apply", "apply", "apply"]);
      const forced = { ...preview, ...preview.resave!, forced: true };
      expect(previewStillHolds(preview, forced)).toBe(true);
      expect(previewStillHolds({ ...preview, resave: { ...preview.resave!, plans: preview.plans } }, forced)).toBe(false);
      await runActivitySet({ ...args, preview, forceAll: true });
      expect(applySavedLoadout.mock.calls.map(([r]) => r.snapshot.loadoutIndex)).toEqual([0, 1, 2]);
    });

    test("frees worn armor with a locked spare from the vault, just before the slot that needs it", async () => {
      const { args, moves, inventory } = crowded();
      const legs = { ...inventory.characters[0].equipped[BUCKETS.legs], locked: true };
      inventory.characters.push({ ...inventory.characters[0], id: "other", inventory: {},
        equipped: { [BUCKETS.legs]: inventory.vault[BUCKETS.legs][0] } });
      inventory.vault[BUCKETS.legs] = [{ ...legs, key: "spare", instanceId: "spare", name: "spare" }];
      moves.mockImplementation(async steps => {
        const before = manager.peekInventory(args.queryClient)!;
        vi.mocked(manager.peekInventory).mockReturnValue({ ...before, inventory: applySteps(before.inventory, steps) });
        return { ok: true };
      });
      await runActivitySet({ ...args, preview: await checkActivitySet(args) });
      const sent = moves.mock.calls.map(([[{ item, to }]]) => [item.key, to.kind === "vault" ? "vault" : to.characterId, "equipped" in to && !!to.equipped]);
      expect(sent).toHaveLength(4);
      expect(sent).toEqual(expect.arrayContaining([["first", "vault", false]]));
      expect(sent.filter(([key]) => key !== "first")).toEqual([["spare", "other", false], ["spare", "other", true], ["final", CHAR, false]]);
      expect(equipInGameSlot).toHaveBeenCalledWith(CHAR, 2);
    });

    test.each([{ snapshot: { ok: false, error: "failed" } }, { cancelled: true }, { unknown: true }, {}])(
      "stops before any release after an unconfirmed save %j", async result => {
        const { args, moves } = crowded();
        applySavedLoadout.mockResolvedValueOnce({ equip: [{ itemInstanceId: "first", ok: true }], plugs: [], ...result });
        await runActivitySet({ ...args, preview: await checkActivitySet(args) });
        expect(applySavedLoadout).toHaveBeenCalledTimes(1);
        expect(moves).not.toHaveBeenCalled();
        expect(equipInGameSlot).not.toHaveBeenCalled();
      },
    );

    test.each(["first", "relief"])("a fresh lock on %s stops the chain before vault relief", async locked => {
      const { args, moves, inventory } = crowded();
      const owner = inventory.characters[0];
      inventory.characters.push({ ...owner, id: "other", equipped: {}, inventory: {} });
      inventory.vault[BUCKETS.legs].push({ ...owner.equipped[BUCKETS.legs], key: "relief", instanceId: "relief" });
      inventory.vaultCapacity = inventory.vaultCount = 2;
      const preview = await checkActivitySet(args);
      if (preview.kind !== "checked") throw Error();
      expect(preview.staging.room.map(step => step.item.key)).toEqual(["relief", "first"]);
      const refreshArmory = async () => {
        const updated = structuredClone(inventory);
        if (locked === "first") updated.characters[0].equipped[BUCKETS.legs].locked = true;
        else updated.vault[BUCKETS.legs][1].locked = true;
        vi.mocked(manager.peekInventory).mockReturnValue({ inventory: updated, membershipId: "1" });
        return args.refreshArmory();
      };
      await runActivitySet({ ...args, preview, refreshArmory });
      expect(slotSnapshotLanded).toHaveBeenCalledTimes(2);
      expect(moves).not.toHaveBeenCalled();
      expect(equipInGameSlot).not.toHaveBeenCalled();
      expect(toastMock.warning).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("Check the set again"));
    });

    test("Re-save all previews a different plan and rejects a changed schedule", async () => {
      const { args, moves } = crowded(["exact", "exact", "exact"], "stuck");
      const result = await checkActivitySet(args);
      if (result.kind !== "checked") throw Error();
      const state = { result, checking: false, again: false, failed: false };
      expect(result.plans[2]).toMatchObject({ kind: "blocked", reason: expect.stringMatching(/^final — No room/) });
      expect(setCheckView(state).applyBlocker).toBeUndefined();
      expect(setCheckView(state, true).applyBlocker).toBeUndefined();
      const staging = result.resave!.staging;
      expect(staging.room[0].beforeSlot).toBe(2);
      expect(previewStillHolds(result, { ...result, forced: true, staging: {
        ...staging, rotation: staging.rotation!.slice(1),
      } })).toBe(false);
      await runActivitySet({ ...args, preview: result, forceAll: true });
      expect(moves).toHaveBeenCalledTimes(2);
      expect(applySavedLoadout.mock.calls.map(([r]) => r.snapshot.loadoutIndex)).toEqual([0, 1, 2]);
    });
  });

  test.each(["slots", "inventory", "recovered"])("confirming Unsure updates every available slot (%s)", async reason => {
    const args = runArgs();
    if (reason === "inventory") args.refreshArmory = async () => ({
      data: lagging, mintedAt: NaN, isSuccess: true, error: null,
    });
    if (reason === "slots") isSlotsFreshForSkip.mockReturnValue(false);
    const preview = await checkActivitySet(reason === "recovered" ? {
      ...args, refreshArmory: async () => ({ data: { ...lagging, incomplete: true }, mintedAt: Date.now(), isSuccess: true, error: null }),
    } : args);
    expect(preview.kind).toBe("unsure");
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(await runActivitySet({ ...args, preview })).toBe(true);
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(reason === "slots" ? 3 : 2);
    expect(planSetSlots.mock.lastCall?.[0]).toMatchObject({ forceAll: true });
    expect(applySavedLoadout.mock.calls.map(([req]) => req.snapshot.loadoutIndex)).toEqual([0, 1]);
    expect(relabelInGameSlot).not.toHaveBeenCalled();
  });

  test("an Unsure confirmation cannot overwrite an edited build or changed slot labels", async () => {
    const args = runArgs();
    isSlotsFreshForSkip.mockReturnValue(false);
    const preview = await checkActivitySet(args);
    const edited = [{ ...loadouts[0], version: 2 }, loadouts[1]];
    expect(await runActivitySet({ ...args, preview, loadouts: edited })).toBe(false);
    const renamed = defaultInGame();
    renamed.identifiers.names.push({ hash: 4, name: "B" });
    renamed.slots[0].nameHash = 4;
    fetchInGameLoadouts.mockResolvedValue(renamed);
    expect(await runActivitySet({ ...args, preview })).toBe(false);
    expect(applySavedLoadout).not.toHaveBeenCalled();
  });

  test("a previewed match stays protected when the run gets stale data", async () => {
    const args = runArgs();
    planSetSlots.mockReturnValueOnce(planFor(["exact", "exact"]));
    const preview = await checkActivitySet(args);
    isSlotsFreshForSkip.mockReturnValue(false);
    expect(await runActivitySet({ ...args, preview })).toBe(false);
    expect(applySavedLoadout).not.toHaveBeenCalled();
  });

  test("an Unsure run explains a transfer blocker before writing any slot", async () => {
    const args = runArgs();
    isSlotsFreshForSkip.mockReturnValue(false);
    const plans = planFor(["apply", "apply"]);
    const first = plans[0];
    if (first.kind === "blocked") throw new Error("Expected a runnable slot");
    first.gear = lagging.pieces;
    planSetSlots.mockReturnValue(plans);
    const preview = await checkActivitySet(args);
    expect(await runActivitySet({ ...args, preview })).toBe(false);
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledWith("Stopped before saving slots", "Refresh your inventory before moving gear");
  });

  test("Apply retries incomplete inventory and stops if it still cannot resolve gear", async () => {
    const args = { ...runArgs(), refreshArmory: async () => ({
      data: { ...lagging, incomplete: true as const }, mintedAt: Date.now(), isSuccess: true, error: null,
    }) };
    const preview = await checkActivitySet(args);
    expect(preview.kind).toBe("unsure");
    expect(await runActivitySet({ ...args, preview })).toBe(false);
    expect(fetchInGameLoadouts).toHaveBeenCalledTimes(2);
    expect(planSetSlots).not.toHaveBeenCalled();
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't run Raid", expect.stringContaining("full inventory"));
  });

  test("returns false when all slots already matched (no writes), and equips last slot", async () => {
    planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const wrote = await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(wrote).toBe(false);
    expect(holdSlotsSettling).not.toHaveBeenCalled();
    expect(applySavedLoadout).not.toHaveBeenCalled();
    expect(equipInGameSlot).toHaveBeenCalledWith(CHAR, 1);
  });

  test.each([CHAR, "other"])("restores only available optional weapons without another snapshot (owner %s)", async characterId => {
    const plans = planFor(["apply", "exact"]);
    const last = plans[1];
    if (last.kind === "blocked") throw Error();
    last.saved = { ...last.saved, loadout: { ...last.saved.loadout, equipped: [] } };
    last.slot.items = [{ itemInstanceId: "gun", itemHash: 1, plugs: {} }];
    planSetSlots.mockReturnValue(plans);
    offCharacterItem.mockReturnValue({ name: "Boots" });
    const data = { ...lagging, weapons: [{ instanceId: "gun", itemHash: 1, slot: "kinetic", characterId }] } as Armory;
    const refreshArmory = vi.fn(async () => ({ data, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(equipInGameSlot).not.toHaveBeenCalled();
    expect(applySavedLoadout).toHaveBeenCalledTimes(2);
    expect((applySavedLoadout.mock.calls[1][0] as { snapshot?: unknown }).snapshot).toBeUndefined();
    expect(applySavedLoadout.mock.calls[1][0].saved.loadout.equipped).toEqual(characterId === CHAR ? [{ id: "gun", hash: 1 }] : []);
    if (characterId !== CHAR) expect(toastMock.warning).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("optional"));
    expect(last.saved.loadout.equipped).toEqual([]);
  });

  test("warns with the equip failure when restoring the skipped last slot fails without reauth", async () => {
    planSetSlots.mockReturnValue(planFor(["exact", "exact"]));
    equipInGameSlot.mockResolvedValue({ ok: false, error: "You're in an activity", reauth: false });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledWith(
      "Raid: 2 of 2 slots ready",
      expect.stringContaining("Couldn't equip slot 2: You're in an activity"),
    );
  });

  test("returns true (re-read slots) and refreshes armory even when an apply loses connection (unknown)", async () => {
    applySavedLoadout.mockResolvedValueOnce({ plan: {}, equip: [], plugs: [], inPlace: [], unknown: true });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const wrote = await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: new QueryClient(),
      forceAll: false,
    });
    expect(wrote).toBe(true);
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(recordSlotWrite).toHaveBeenCalled();
    expect(refreshArmory).toHaveBeenCalledTimes(2);
  });

  const refusedPlug = (message: string, blocked?: true) => ({
    plan: {}, equip: [], plugs: [
      ...(blocked ? [{ itemInstanceId: "boots", socketIndex: 1, plugItemHash: 6, ok: false, message: "Hidden socket" }] : []),
      { itemInstanceId: "boots", socketIndex: 0, plugItemHash: 5, ok: false, message, blocked },
    ],
    inPlace: [], verificationError: "Bungie still shows a different plug",
  });

  test("skips a slot whose mod Bungie refused, and says why", async () => {
    applySavedLoadout.mockResolvedValueOnce(refusedPlug("You don't own that mod"));
    await runActivitySet(runArgs());
    expect(applySavedLoadout).toHaveBeenCalledTimes(2);
    expect(toastMock.warning).toHaveBeenCalledWith(
      "Raid: 1 of 2 slots ready", expect.stringContaining("Slot 1: You don't own that mod"),
    );
  });

  test("gives Bungie's words for trouble that ends the set", async () => {
    const plug = { itemInstanceId: "boots", socketIndex: 0, plugItemHash: 5, ok: false, message: "Try again later", code: 1618, unknown: true };
    applySavedLoadout.mockResolvedValueOnce({ plan: {}, equip: [], plugs: [plug], inPlace: [], unknown: true });
    await runActivitySet(runArgs());
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("Slot 1: Try again later"));
  });

  test("skips a slot Bungie refused to relabel, but stops when the answer was lost", async () => {
    const refused = { ok: false, error: "No", reauth: false };
    for (const [result, calls] of [[refused, 2], [{ ...refused, blocked: true }, 1], [{ ...refused, unknown: true }, 1]] as const) {
      relabelInGameSlot.mockClear();
      planSetSlots.mockReturnValue(planFor(["relabel-only", "relabel-only"]));
      relabelInGameSlot.mockResolvedValueOnce(result);
      await runActivitySet(runArgs());
      expect(relabelInGameSlot).toHaveBeenCalledTimes(calls);
    }
  });

  test.each([
    ["a mod", refusedPlug("You're in an activity", true)],
    ["the slot save", { plan: {}, equip: [], plugs: [], inPlace: [], snapshot: { ok: false, error: "You're in an activity", reauth: false, blocked: true } }],
  ])("stops the set when %s is refused and the next would be too", async (_, outcome) => {
    applySavedLoadout.mockResolvedValueOnce(outcome);
    await runActivitySet(runArgs());
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("Slot 1: You're in an activity; Stopped before 1 more"));
  });
});
