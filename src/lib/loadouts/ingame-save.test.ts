import { slotQuery } from "./use-ingame-loadouts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { LoadoutWeapon } from "@/lib/armory/weapons";
import type { InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import {
  clearInGameSlots,
  customizeInGameSlot,
  createLoadoutActionGap, fetchInGameLoadouts, isSlotsFreshForSkip,
  equipInGameSlot,
  inGameLoadoutsKey,
  holdSlotsSettling,
  isReadNewerThanWrite,
  recordSlotWrite,
  relabelInGameSlot,
  rereadInGameSlots,
  settleSnapshot,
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

  test("independent clicks preview together, pace writes, roll back one refusal and share one read", async () => {
    // Let any prior action's gap expire before measuring this burst.
    await vi.advanceTimersByTimeAsync(5000);
    const calls: { method: string; at: number }[] = [];
    const statuses = [200, 429, 200];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? "GET", at: Date.now() });
      if (!init.method) return Response.json({
        ...slots, mintedAt: Date.now(), serverNow: Date.now(),
        slots: [{ ...filled(0), empty: true, items: [] }, filled(1), { ...filled(2), nameHash: 7 }],
      });
      const status = statuses.shift();
      return Response.json(status === 200 ? { ok: true } : { error: "Throttled" }, { status });
    }));
    const first = clearInGameSlots({ queryClient, characterId: "c1", indexes: [0] });
    const second = clearInGameSlots({ queryClient, characterId: "c1", indexes: [1] });
    const rename = customizeInGameSlot(queryClient, "c1", {
      loadoutIndex: 2, nameHash: 7, iconHash: 1, colorHash: 1,
    });
    expect(emptied()).toEqual([0, 1]);
    expect(queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey("c1"))!.slots[2].nameHash).toBe(7);
    await vi.advanceTimersByTimeAsync(2500);
    expect(emptied()).toEqual([0]);
    await vi.runAllTimersAsync();
    expect((await first).cleared).toBe(1);
    expect((await second).failure?.index).toBe(1);
    expect((await rename).failure).toBeUndefined();
    expect(emptied()).toEqual([0]);
    expect(calls.map((c) => c.method)).toEqual(["DELETE", "DELETE", "PATCH", "GET"]);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(1000);
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(1000);
  });

  test.each(["failed delete", "snapshot", "failed snapshot"])("a later edit keeps the %s copy guard through its read", async (prior) => {
    const id = `guard-${prior}`;
    queryClient.setQueryData(inGameLoadoutsKey(id), slots);
    const sent: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      if (!init.method) return Response.json({ ...slots, mintedAt: Date.now() });
      sent.push(Date.now());
      if (init.method === "DELETE") throw new Error("Lost response");
      return Response.json({ ok: true });
    }));
    const choice = { loadoutIndex: 1, nameHash: 7, iconHash: 1, colorHash: 1 };
    if (prior === "failed snapshot") await vi.advanceTimersByTimeAsync(60_000);
    const start = Date.now();
    if (prior === "failed snapshot") {
      await settleSnapshot({ snapshot: { ok: false, reauth: false, error: "Throttled" } }, id, choice, queryClient);
      void rereadInGameSlots(queryClient, id);
    } else if (prior === "snapshot") {
      slotSnapshotLanded({ queryClient, character: { id, subclassItems: [] } as unknown as ArmoryCharacter,
        choice: { ...choice, loadoutIndex: 0 }, pieces: [] });
      void rereadInGameSlots(queryClient, id);
    } else {
      void clearInGameSlots({ queryClient, characterId: id, indexes: [0] });
    }
    const edit = customizeInGameSlot(queryClient, id, choice);
    const count = prior === "failed delete" ? 2 : 1;
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < count && sent.length < count; i++) await vi.advanceTimersToNextTimerAsync();
    expect(sent).toHaveLength(count);
    await edit;
    if (prior !== "failed delete") expect(sent[0] - start).toBeGreaterThanOrEqual(1000);
    await vi.advanceTimersByTimeAsync(2200);
    const probe = await fetchInGameLoadouts(id);
    expect(isReadNewerThanWrite(id, probe)).toBe(true);
    expect(isSlotsFreshForSkip(id, probe)).toBe(false);
    await vi.runAllTimersAsync();
    expect(isSlotsFreshForSkip(id, await fetchInGameLoadouts(id))).toBe(true);
  });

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

  test.each([0, 1800, 4200])("set verification credits %i ms after the last save and keeps later attempts", async elapsed => {
    const id = `restore-${elapsed}`;
    const start = Date.now();
    recordSlotWrite(id);
    await vi.advanceTimersByTimeAsync(5000);
    recordSlotWrite(id);
    const written = Date.now();
    await vi.advanceTimersByTimeAsync(elapsed);
    const times: number[] = [];
    vi.stubGlobal("fetch", async () => {
      times.push(Date.now() - written);
      // The first read is too old even when its contents match. The second is fresh but wrong.
      return Response.json({ ...slots, mintedAt: times.length === 1 ? written + 1999 : Date.now(),
        slots: times.length === 2 ? [] : slots.slots });
    });
    const pending = rereadInGameSlots(new QueryClient(), id, start, { verification: { matches: data => data.slots.length === 3 } });
    await vi.runAllTimersAsync();
    expect((await pending)?.slots).toEqual(slots.slots);
    expect(times).toEqual([Math.max(3000, elapsed), elapsed + 6000, elapsed + 9000]);
  });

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

describe("equipInGameSlot and isSlotsFreshForSkip", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("equipInGameSlot sends PUT with characterId and loadoutIndex", async () => {
    const fetchMock = bungie(200);
    expect(await equipInGameSlot("c1", 4)).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ characterId: "c1", loadoutIndex: 4 });
  });

  test("cached slots remain usable unless there is evidence against them", () => {
    const id = "freshness";
    const t = 100_000;
    const cached = { ...slots, stamp: stamp(t), serverNow: t, mintedAt: t - 60_000 };
    expect(isSlotsFreshForSkip(id, cached)).toBe(true);
    expect(isSlotsFreshForSkip(id, { ...cached, mintedAt: undefined })).toBe(false);
    expect(isSlotsFreshForSkip(id, { ...cached, mintedAt: NaN })).toBe(false);
    const release = holdSlotsSettling(id);
    expect(isSlotsFreshForSkip(id, cached)).toBe(false);
    release();
    expect(isSlotsFreshForSkip(id, cached)).toBe(true);

    // Browser clock 60 s behind Bungie. The post-write margin uses server time.
    recordSlotWrite(id, t);
    const latest = { ...slots, stamp: stamp(t + 3000, 1), serverNow: t + 63_000 };
    expect(isSlotsFreshForSkip(id, { ...latest, mintedAt: t + 61_000 })).toBe(false);
    expect(isSlotsFreshForSkip(id, { ...latest, mintedAt: t + 62_500 })).toBe(true);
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
  recordSlotWrite("delayed", 12_000);
  expect(isSlotsFreshForSkip("delayed", { ...slots, mintedAt: 10_000, serverNow: 10_000,
    stamp: { ...stamp(15_000, 1), started: 9_500 } })).toBe(false);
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
    const pending = rereadInGameSlots(new QueryClient(), "content", since, { verification: { matches: data => data.slots[0].nameHash === 2 } });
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
