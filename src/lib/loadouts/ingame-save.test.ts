import { slotQuery } from "./use-ingame-loadouts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { LoadoutWeapon } from "@/lib/armory/weapons";
import type { InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import {
  clearInGameSlots,
  createLoadoutActionGap, fetchInGameLoadouts, isSlotsFreshForSkip,
  equipInGameSlot,
  inGameLoadoutsKey,
  isMintedFresh,
  isReadNewerThanWrite,
  recordSlotWrite,
  relabelInGameSlot,
  rereadInGameSlots,
  SKIP_FRESHNESS_SLACK_MS,
  slotSnapshotLanded,
  storeSlotsRead,
} from "./ingame-save";

const signOut = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/auth/sign-out", () => ({ handleSessionExpired: signOut }));

const stamp = (time: number, epoch = 0) => ({ started: time, receivedAt: time, epoch, sequence: 1 });
const filled = (index: number) => ({
  index,
  nameHash: 1,
  iconHash: 1,
  colorHash: 1,
  items: [{ itemInstanceId: "6917529" }],
  empty: false,
});
const slots: InGameLoadoutsResponse = {
  slots: [filled(0), filled(1), filled(2)],
  identifiers: { names: [], icons: [], colors: [] },
};

/** The slot writes, leaving out the re-reads that follow them. */
const deletes = (fetchMock: { mock: { calls: [string, RequestInit?][] } }) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

/** Answers each DELETE in turn with the given status (200 = cleared). */
function bungie(...statuses: number[]) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
    const status = statuses.shift() ?? 200;
    return status === 200
      ? Response.json({ ok: true })
      : Response.json(
          { error: status === 401 ? "Not signed in" : "Throttled", reauth: status === 401 },
          { status },
        );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("relabelInGameSlot", () => {
  const choice = { loadoutIndex: 1, nameHash: 7, iconHash: 8, colorHash: 9 };
  let queryClient: QueryClient;
  beforeEach(() => {
    queryClient = new QueryClient();
    queryClient.setQueryData(inGameLoadoutsKey("c1"), slots);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    signOut.mockClear();
  });
  const cached = () => queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c1"))!;

  test("sends the new labels and updates only that slot", async () => {
    const fetchMock = bungie(200);
    expect((await relabelInGameSlot({ characterId: "c1", choice, queryClient })).ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ characterId: "c1", ...choice });
    expect(cached().slots[1]).toMatchObject({ nameHash: 7, iconHash: 8, colorHash: 9, empty: false });
    expect(cached().slots[1].items).toHaveLength(1);
    expect(cached().slots[0].nameHash).toBe(1);
  });

  test("a refusal changes nothing", async () => {
    bungie(500);
    expect((await relabelInGameSlot({ characterId: "c1", choice, queryClient })).ok).toBe(false);
    expect(cached().slots[1].nameHash).toBe(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  test("a dead session signs out", async () => {
    bungie(401);
    await relabelInGameSlot({ characterId: "c1", choice, queryClient });
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("clearInGameSlots", () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = new QueryClient();
    queryClient.setQueryData(inGameLoadoutsKey("c1"), slots);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    signOut.mockClear();
  });

  const run = async (indexes: number[]) => {
    const onProgress = vi.fn();
    const pending = clearInGameSlots({ characterId: "c1", indexes, queryClient, onProgress });
    await vi.runAllTimersAsync();
    return { result: await pending, onProgress };
  };
  const emptied = () =>
    queryClient
      .getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c1"))!
      .slots.filter((s) => s.empty)
      .map((s) => s.index);

  test("clears each slot in order and marks it empty in the shared query", async () => {
    const fetchMock = bungie(200, 200);
    const { result, onProgress } = await run([0, 2]);
    expect(result).toEqual({ cleared: 2, failure: undefined });
    expect(deletes(fetchMock).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { characterId: "c1", loadoutIndex: 0 },
      { characterId: "c1", loadoutIndex: 2 },
    ]);
    expect(onProgress.mock.calls).toEqual([[1], [2]]);
    expect(emptied()).toEqual([0, 2]);
  });

  test("stops at the first failure and leaves the rest untried", async () => {
    const fetchMock = bungie(200, 502);
    const { result } = await run([0, 1, 2]);
    expect(result).toEqual({ cleared: 1, failure: { index: 1, error: "Throttled", reauth: false } });
    expect(deletes(fetchMock)).toHaveLength(2);
    expect(emptied()).toEqual([0]);
    expect(signOut).not.toHaveBeenCalled();
  });

  test("a dead session signs out", async () => {
    bungie(401);
    const { result } = await run([0, 1]);
    expect(result.failure).toEqual({ index: 0, error: "Not signed in", reauth: true });
    expect(signOut).toHaveBeenCalledWith(queryClient);
  });
});

describe("rereadInGameSlots", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.unstubAllGlobals());

  test("drops reads from before the write, and takes the first one after it", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inGameLoadoutsKey("c-reread"), slots);
    const since = Date.now();
    const answers = [since - 60_000, since + 2500].map((mintedAt, i) => ({
      ...slots,
      slots: slots.slots.map((s) => ({ ...s, nameHash: 100 + i })),
      mintedAt,
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(answers.shift() ?? answers[0])));
    const reading = rereadInGameSlots(queryClient, "c-reread", since);
    await vi.runAllTimersAsync();
    await reading;
    expect(queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c-reread"))!.slots[0].nameHash).toBe(101);
  });

  test("a read that never catches up leaves the slots as they are", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inGameLoadoutsKey("c1"), slots);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...slots, slots: [], mintedAt: 0 })));
    const reading = rereadInGameSlots(queryClient, "c1", Date.now());
    await vi.runAllTimersAsync();
    await reading;
    expect(queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c1"))!.slots).toHaveLength(3);
  });
});

describe("equipInGameSlot and isMintedFresh", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("equipInGameSlot sends PUT with characterId and loadoutIndex", async () => {
    const fetchMock = bungie(200);
    expect(await equipInGameSlot("c1", 4)).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ characterId: "c1", loadoutIndex: 4 });
  });

  test("isMintedFresh refuses stale, settling, timestamp-less, or browser-clock-skewed reads", () => {
    const t = 100_000;
    expect(
      isMintedFresh({ mintedAt: undefined, serverNow: t, receivedAt: t, lastWriteAt: undefined, isSettling: false }),
    ).toBe(false);
    expect(
      isMintedFresh({ mintedAt: t, serverNow: t, receivedAt: t, lastWriteAt: undefined, isSettling: true }),
    ).toBe(false);
    // Cached profile older than SKIP_FRESHNESS_SLACK_MS before serverNow.
    expect(
      isMintedFresh({
        mintedAt: t - SKIP_FRESHNESS_SLACK_MS - 1,
        serverNow: t,
        receivedAt: t,
        lastWriteAt: undefined,
        isSettling: false,
      }),
    ).toBe(false);
    // Browser clock 60 s behind server clock: profile minted 40 s before serverNow must still be rejected!
    expect(
      isMintedFresh({
        mintedAt: t - 40_000,
        serverNow: t,
        receivedAt: t - 60_000,
        lastWriteAt: undefined,
        isSettling: false,
      }),
    ).toBe(false);
    // Not strictly minted after our last write (+ clock slack).
    expect(
      isMintedFresh({ mintedAt: t + 1000, serverNow: t + 2000, receivedAt: t + 2000, lastWriteAt: t, isSettling: false }),
    ).toBe(false);
    // Freshly minted after our last write + slack.
    expect(
      isMintedFresh({ mintedAt: t + 2500, serverNow: t + 2500, receivedAt: t + 2500, lastWriteAt: t, isSettling: false }),
    ).toBe(true);
  });

  test("slotSnapshotLanded updates slot items and labels without bumping mintedAt, and preview freshness matches reread", () => {
    const queryClient = new QueryClient();
    const mintedAt = 50_000;
    queryClient.setQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c-opt"), {
      ...slots,
      mintedAt,
      slots: [{ index: 0, nameHash: 1, iconHash: 1, colorHash: 1, items: [], empty: true }],
    });
    const character = {
      id: "c-opt",
      subclassItems: [
        {
          instanceId: "sub1",
          itemHash: 100,
          equipped: true,
          abilitySockets: { 0: 10 },
          aspectSockets: { 1: 20 },
          fragmentSockets: { 2: 30 },
        },
      ],
      artifacts: [
        {
          instanceId: "art1",
          itemHash: 400,
          equipped: true,
          perks: { 3: 70, 5: 80 },
        },
      ],
    } as unknown as ArmoryCharacter;
    const weapons = [{ instanceId: "w1", itemHash: 200, location: "equipped", characterId: "c-opt" }] as unknown as LoadoutWeapon[];
    const pieces = [
      {
        instanceId: "p1",
        itemHash: 300,
        location: "equipped",
        characterId: "c-opt",
        armorSockets: [{ index: 0, plugHash: 40 }],
        cosmeticSockets: { shader: { index: 4, plugHash: 50 }, ornament: { index: 10, plugHash: 60 } },
      },
      { instanceId: "p2", itemHash: 301, location: "vault" },
    ] as unknown as ArmorPiece[];

    recordSlotWrite("c-opt", 50_000);
    slotSnapshotLanded({
      queryClient,
      character,
      choice: { loadoutIndex: 0, nameHash: 7, iconHash: 8, colorHash: 9 },
      pieces,
      weapons,
    });
    const updated = queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c-opt"))!;
    expect(updated.mintedAt).toBe(mintedAt);
    expect(isReadNewerThanWrite("c-opt", { ...updated, stamp: stamp(50_000) })).toBe(false);
    expect(isReadNewerThanWrite("c-opt", { ...updated, mintedAt: Date.now() + 3000, stamp: stamp(Date.now(), 2) })).toBe(true);
    expect(updated.slots[0]).toEqual({
      index: 0,
      nameHash: 7,
      iconHash: 8,
      colorHash: 9,
      empty: false,
      items: [
        { itemInstanceId: "sub1", itemHash: 100, plugs: { 0: 10, 1: 20, 2: 30 } },
        { itemInstanceId: "w1", itemHash: 200 },
        { itemInstanceId: "p1", itemHash: 300, plugs: { 0: 40, 4: 50, 10: 60 } },
        { itemInstanceId: "art1", itemHash: 400, plugs: { 3: 70, 5: 80 } },
      ],
    });
  });
});

describe("storeSlotsRead", () => {
  const read = (mintedAt: number, epoch = 0) =>
    ({ ...slots, mintedAt, serverNow: mintedAt, stamp: stamp(mintedAt, epoch) });

  test("keeps a read minted after the last write and drops an older one", () => {
    const queryClient = new QueryClient();
    recordSlotWrite("c-store", 100_000);
    expect(storeSlotsRead(queryClient, "c-store", read(90_000, 1))).toBe(false);
    expect(queryClient.getQueryData(inGameLoadoutsKey("c-store"))).toBeUndefined();
    const fresh = read(200_000, 1);
    expect(storeSlotsRead(queryClient, "c-store", fresh)).toBe(true);
    expect(queryClient.getQueryData(inGameLoadoutsKey("c-store"))).toBe(fresh);
  });

  test("with `since`, a read must also be minted after it", () => {
    const queryClient = new QueryClient();
    expect(storeSlotsRead(queryClient, "c-since", read(150_000), 300_000)).toBe(false);
    expect(storeSlotsRead(queryClient, "c-since", read(400_000), 300_000)).toBe(true);
  });
});

test("a delayed pre-write response is stale even if receipt time suggests clock skew", () => {
  expect(isMintedFresh({ mintedAt: 10_000, serverNow: 10_000, startedAt: 9_500,
    receivedAt: 15_000, lastWriteAt: 12_000, isSettling: false })).toBe(false);
  expect(isMintedFresh({ mintedAt: 10_000, serverNow: 10_000, receivedAt: 10_000,
    now: 25_001, lastWriteAt: undefined, isSettling: false })).toBe(false);
});

test("a late check cannot replace a newer slot mint", () => {
  const queryClient = new QueryClient();
  expect(storeSlotsRead(queryClient, "late", { ...slots, stamp: stamp(20_000), mintedAt: 20_000 })).toBe(true);
  expect(storeSlotsRead(queryClient, "late", { ...slots, stamp: stamp(20_000), mintedAt: 10_000 })).toBe(false);
});

test("one shared poll waits for actual contents even after a new mint", async () => {
  vi.useFakeTimers();
  try {
    const since = Date.now();
    const fetch = vi.fn(async () => Response.json({ ...slots, mintedAt: Date.now(),
      slots: [{ ...filled(0), nameHash: Date.now() - since < 5000 ? 1 : 2 }] }));
    vi.stubGlobal("fetch", fetch);
    const pending = rereadInGameSlots(new QueryClient(), "content", since, data => data.slots[0].nameHash === 2);
    await vi.runAllTimersAsync();
    expect((await pending)?.slots[0].nameHash).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("read provenance survives copying and a slow parallel profile", async () => {
  vi.useFakeTimers();
  try {
    const now = Date.now();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...slots, mintedAt: now - 12_000, serverNow: now })));
    const read = structuredClone(await fetchInGameLoadouts("parallel"));
    await vi.advanceTimersByTimeAsync(4000);
    expect(isSlotsFreshForSkip("parallel", read)).toBe(true);
    expect(isSlotsFreshForSkip("parallel", read, Date.now())).toBe(false);
    recordSlotWrite("parallel");
    expect(isSlotsFreshForSkip("parallel", { ...read })).toBe(false);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("slow slot actions still leave a full second from completion", async () => {
  vi.useFakeTimers();
  try {
    const gap = createLoadoutActionGap();
    await vi.advanceTimersByTimeAsync(1200);
    gap.mark();
    const finished = Date.now();
    const waiting = gap.wait();
    await vi.runAllTimersAsync();
    await waiting;
    expect(Date.now() - finished).toBe(1000);
  } finally {
    vi.useRealTimers();
  }
});

test("a reopened slot list with no cache retries a pre-write read", async () => {
  vi.useFakeTimers();
  try {
    const queryClient = new QueryClient();
    const now = Date.now();
    recordSlotWrite("reopened", now);
    const fetch = vi.fn(async () => Response.json({ ...slots, mintedAt: Date.now(), serverNow: Date.now() }));
    vi.stubGlobal("fetch", fetch);
    const pending = queryClient.fetchQuery(slotQuery(queryClient, "reopened"));
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).mintedAt).toBe(now + 3000);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
