import { beforeEach, describe, expect, test, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { Armory } from "../armory/fetch";
import type { Manifest } from "../manifest/load";
import type { ActivitySet } from "./activity-sets";
import type { SavedLoadout } from "./types";

const applySavedLoadout = vi.fn();
const fetchInGameLoadouts = vi.fn();
const snapshotInGame = vi.fn();
const waitBetweenLoadoutActions = vi.fn();
const handleSessionExpired = vi.fn();
const signOutForReauth = vi.fn();
vi.mock("./apply-client", () => ({
  applySavedLoadout: (...args: unknown[]) => applySavedLoadout(...args),
}));
vi.mock("./ingame-save", () => ({
  fetchInGameLoadouts: (...args: unknown[]) => fetchInGameLoadouts(...args),
  fullyApplied: () => true,
  snapshotInGame: (...args: unknown[]) => snapshotInGame(...args),
  waitBetweenLoadoutActions: (...args: unknown[]) => waitBetweenLoadoutActions(...args),
  InGameLoadoutsError: class extends Error {},
}));
vi.mock("./resolve", () => ({ resolveLoadout: () => ({ actionable: true, armor: [], weapons: [] }) }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/sign-out", () => ({
  handleSessionExpired: (...args: unknown[]) => handleSessionExpired(...args),
  signOutForReauth: (...args: unknown[]) => signOutForReauth(...args),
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
    snapshotInGame.mockReset();
    waitBetweenLoadoutActions.mockReset();
    handleSessionExpired.mockReset();
    signOutForReauth.mockReset();
    fetchInGameLoadouts.mockResolvedValue(defaultInGame());
    snapshotInGame.mockResolvedValue({ ok: true });
    waitBetweenLoadoutActions.mockResolvedValue(undefined);
    applySavedLoadout.mockResolvedValue({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      items: { boots: { sockets: { 0: 99 }, energy: { capacity: 10, used: 3 } } },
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
    // Server handled SnapshotLoadout directly inside apply-loadout.
    expect(snapshotInGame).not.toHaveBeenCalled();
    expect(waitBetweenLoadoutActions).not.toHaveBeenCalled();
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

  test("falls back to standalone snapshotInGame when the server doesn't return a snapshot outcome", async () => {
    applySavedLoadout.mockResolvedValue({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
    });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    await runActivitySet({
      set: { ...set, slots: [set.slots[0]] },
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient: {} as QueryClient,
    });
    expect(waitBetweenLoadoutActions).toHaveBeenCalledTimes(1);
    expect(snapshotInGame).toHaveBeenCalledTimes(1);
  });

  test("clears cookies via signOutForReauth when a streamed snapshot reports reauth", async () => {
    applySavedLoadout.mockResolvedValue({
      plan: {},
      equip: [{ itemInstanceId: "boots", ok: true }],
      plugs: [],
      inPlace: [],
      snapshot: { ok: false, error: "Bungie needs you to sign in again", reauth: true },
    });
    const refreshArmory = vi.fn(async () => ({ data: lagging, mintedAt: Date.now(), isSuccess: true, error: null }));
    const queryClient = {} as QueryClient;
    await runActivitySet({
      set,
      loadouts,
      armory: lagging,
      refreshArmory: refreshArmory as never,
      manifest: {} as Manifest,
      queryClient,
    });
    expect(signOutForReauth).toHaveBeenCalledWith(queryClient);
    expect(handleSessionExpired).not.toHaveBeenCalled();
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
