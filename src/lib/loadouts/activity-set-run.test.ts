import { beforeEach, describe, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { Armory } from "../armory/fetch";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import type { SavedLoadout } from "./types";

const applySavedLoadout = vi.fn();
const fetchInGameLoadouts = vi.fn();
const settleSnapshot = vi.fn();
const handleSessionExpired = vi.fn();
vi.mock("./apply-client", () => ({
  applySavedLoadout: (...args: unknown[]) => applySavedLoadout(...args),
}));
vi.mock("./ingame-save", () => ({
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  fullyApplied: (o: { equip?: { ok: boolean }[]; plugs?: { ok: boolean }[] }) =>
    (o.equip ?? []).every((r) => r.ok) && (o.plugs ?? []).every((r) => r.ok),
  settleSnapshot: (...args: unknown[]) => settleSnapshot(...args),
  InGameLoadoutsError: class extends Error {},
}));
vi.mock("./resolve", () => ({ resolveLoadout: () => ({ actionable: true, armor: [], weapons: [] }) }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/sign-out", () => ({
  handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args),
}));

const { runActivitySet } = await import("./activity-set-run");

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
const loadouts = ["a", "b"].map((id) => ({ id, loadout: { name: id } })) as unknown as SavedLoadout[];

const defaultInGame = () => ({
  slots: [0, 1].map((index) => ({ index, nameHash: 1, iconHash: 2, colorHash: 3, items: [{}], empty: false })),
  identifiers: { names: [{ hash: 1, name: "A" }], icons: [{ hash: 2, path: "" }], colors: [{ hash: 3, path: "" }] },
});

describe("runActivitySet", () => {
  beforeEach(() => {
    applySavedLoadout.mockReset();
    fetchInGameLoadouts.mockReset();
    settleSnapshot.mockReset();
    handleSessionExpired.mockReset();
    fetchInGameLoadouts.mockResolvedValue(defaultInGame());
    settleSnapshot.mockImplementation(async (o: { snapshot?: unknown }) => o.snapshot ?? { ok: true });
    applySavedLoadout.mockResolvedValue({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      items: { boots: { sockets: [{ plugHash: 99 }], energy: { capacity: 10, used: 3 } } },
      snapshot: { ok: true },
    });
  });

  test("plans each loadout from where the last one left gear and sockets without re-reading the profile mid-run", async () => {
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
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
    // Once at startup, once at end — never between slots.
    expect(refreshArmory).toHaveBeenCalledTimes(2);
    expect(settleSnapshot).toHaveBeenCalledTimes(2);
  });

  test("fetches in-game slots and the initial fresh profile in parallel", async () => {
    let resolveSlots!: (value: ReturnType<typeof defaultInGame>) => void;
    fetchInGameLoadouts.mockReturnValue(new Promise((r) => { resolveSlots = r; }));
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const running = runActivitySet({
      set: { ...set, slots: [set.slots[0]] },
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    await Promise.resolve();
    expect(refreshArmory).toHaveBeenCalledTimes(1);
    resolveSlots(defaultInGame());
    await running;
  });

  test("stops immediately when a slot returns unknown (dropped connection) without starting slot 2", async () => {
    applySavedLoadout.mockResolvedValueOnce({
      plan: {},
      equip: [],
      plugs: [],
      inPlace: [],
      unknown: true,
    });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
    expect(settleSnapshot).not.toHaveBeenCalled();
  });

  test("re-reads freshArmory after a failed slot so later slots don't plan from stale local tracking", async () => {
    const recovered = {
      ...lagging,
      pieces: [{ ...lagging.pieces[0], location: "inventory", characterId: CHAR }],
    };
    const refreshArmory = vi
      .fn()
      .mockResolvedValueOnce({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null })
      .mockResolvedValueOnce({ data: recovered, mintedAt: Date.now(), isSuccess: true, error: null })
      .mockResolvedValueOnce({ data: recovered, mintedAt: Date.now(), isSuccess: true, error: null });
    applySavedLoadout.mockResolvedValueOnce(null);
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(2);
    expect((applySavedLoadout.mock.calls[1][0] as { armory: Armory["pieces"] }).armory[0]).toMatchObject({
      location: "inventory",
    });
  });

  test("stops the run when settleSnapshot reports reauth", async () => {
    settleSnapshot.mockResolvedValueOnce({
      ok: false,
      error: "Bungie needs you to sign in again",
      reauth: true,
    });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    expect(applySavedLoadout).toHaveBeenCalledTimes(1);
  });

  test("starts from a fresh profile rather than the page's copy", async () => {
    const live = { ...lagging, pieces: [{ ...lagging.pieces[0], location: "inventory", characterId: CHAR }] };
    const refreshArmory = vi.fn(async () => ({ data: live, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set: { ...set, slots: [set.slots[0]] },
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    expect((applySavedLoadout.mock.calls[0][0] as { armory: Armory["pieces"] }).armory[0]).toMatchObject({
      location: "inventory",
    });
  });
});
