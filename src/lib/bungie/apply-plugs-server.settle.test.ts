// What an apply does once its first plan has run: fragments wait for the aspects that open
// their sockets, a mod knocked off along the way goes back in, and whatever still isn't
// there is a failure, so "Saved" is never said over a missing plug.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getItem, insertSocketPlugFree, E_HEAD, SUPER_FONT, HELMET, CHARACTER, itemResponse, fakeBungie, http } from "./apply-plugs-fixtures";
import { BungieHttpError } from "./http";
import { SINGLE_APPLY, SINGLE_SNAPSHOT, setSlotPolicy, type ApplyPolicy } from "../loadouts/apply-policy";
import type { ApplyTargets, SubclassTarget } from "../loadouts/apply-targets";
import type { ItemResult } from "./equip-server";

const { applyPlugTargets, summarize, CLOSED_SOCKET_MESSAGE, DISPLACED_MESSAGE } = await import("./apply-plugs-server");

const SUBCLASS = "900";
const E_FRAGMENT = 91, OLD = 100, SMALL = 101, BIG = 102;
/** Sockets: one aspect, then four fragments. SMALL opens one of them, BIG three. */
const OPENS: Record<number, number> = { [OLD]: 0, [SMALL]: 1, [BIG]: 3 };
const subclass = (desired: number[], count = 3): ApplyTargets["items"][number] => ({
  kind: "subclass", itemInstanceId: SUBCLASS, groups: [
    { kind: "aspect", start: 0, count: 1, desired: [BIG] },
    { kind: "fragment", start: 1, count, desired, clearUnused: true, emptyHash: E_FRAGMENT },
  ],
});

/** Bungie holding one subclass. `stale`: an insert's answer shows the sockets as they were open before it. */
function fakeSubclass(sockets: number[], { stale = false, refuse = 0, opens = OPENS } = {}) {
  const answer = (aspect: number) => {
    const item = itemResponse({ capacity: 0, sockets });
    for (const [i, s] of item.sockets.data.sockets.entries()) if (i > opens[aspect]) s.isVisible = s.isEnabled = false;
    return item;
  };
  getItem.mockImplementation(async () => ({ Response: answer(sockets[0]) }));
  insertSocketPlugFree.mockImplementation(async (_http, { plug }) => {
    const before = sockets[0];
    if (plug.plugItemHash === refuse) throw new BungieHttpError(200, "DestinySocketActionNotAllowed", 1678);
    if (plug.socketIndex > opens[before]) throw new BungieHttpError(200, "DestinySocketNotAvailable", 1678);
    sockets[plug.socketIndex] = plug.plugItemHash;
    return { Response: { item: answer(stale ? before : sockets[0]) } };
  });
  return sockets;
}

async function run(items: ApplyTargets["items"], policy: ApplyPolicy = SINGLE_APPLY, equip: ItemResult[] = []) {
  /** Each plan sent to the card: what it inserts, and what it found in place. */
  const plans: number[][][] = [];
  const hashes = (plugs: { plugItemHash: number }[]) => plugs.map((p) => p.plugItemHash);
  const pending = applyPlugTargets({
    http, membershipType: 3, membershipId: "123", characterId: CHARACTER, equip, policy, targets: { items, costs: {} },
    onPlanned: ({ plugs, inPlace }) => plans.push([hashes(plugs), hashes(inPlace)]),
  });
  await vi.runAllTimersAsync();
  const out = await pending;
  return {
    ...out, plans, summary: summarize(items.length, out.plan, out.outcomes),
    sent: insertSocketPlugFree.mock.calls.map(([, r]) => r.plug.plugItemHash),
    failed: out.outcomes.flatMap(({ result: r }) => (r.ok ? [] : [[r.plugItemHash, r.message]])),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  getItem.mockReset();
  insertSocketPlugFree.mockReset();
});

const POLICIES = [["Equip", SINGLE_APPLY], ["Save in-game", SINGLE_SNAPSHOT], ["activity set", setSlotPolicy()]] as const;

describe("fragments after an aspect change", () => {
  test.each(POLICIES)("all go in, before anything that comes after the subclass (%s)", async (_, policy) => {
    const real = fakeSubclass([SMALL, 201, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    const out = await run([subclass([202, 203, 204])], policy);
    expect(real).toEqual([BIG, 202, 203, 204, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
    expect(out.verificationError).toBeUndefined();
    // The card first gets the one fragment with an open socket, then the full list.
    expect(out.plans).toEqual([[[BIG, 202], []], [[BIG, 202, 203, 204], []]]);
    expect(out.summary).toMatchObject({ sent: 4, inserted: 4, inPlace: 0 });
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  test.each(POLICIES)("a lagging aspect answer costs one read, not the fragments (%s)", async (_, policy) => {
    const real = fakeSubclass([SMALL, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { stale: true });
    const out = await run([subclass([202, 203, 204])], policy);
    expect(real).toEqual([BIG, 202, 203, 204, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
    expect(getItem).toHaveBeenCalledTimes(2);
  });

  test.each(POLICIES)("a lagging answer can't hide a fragment the loadout doesn't want (%s)", async (_, policy) => {
    const real = fakeSubclass([SMALL, 202, 209, E_FRAGMENT, E_FRAGMENT], { stale: true });
    const out = await run([subclass([202])], policy);
    expect(real).toEqual([BIG, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
  });

  test("an unwanted one behind a slot that still reads as closed blocks the save", async () => {
    const real = fakeSubclass([SMALL, 202, 209, E_FRAGMENT, E_FRAGMENT], { stale: true });
    const lagged = itemResponse({ capacity: 0, sockets: [...real] });
    for (const s of lagged.sockets.data.sockets.slice(2)) s.isVisible = s.isEnabled = false;
    getItem.mockResolvedValue({ Response: lagged });
    const out = await run([subclass([202])], SINGLE_SNAPSHOT);
    expect(out.failed).toEqual([[E_FRAGMENT, CLOSED_SOCKET_MESSAGE]]);
  });

  test("go in after an aspect that only the repair pass put back", async () => {
    const real = fakeSubclass([SMALL, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { stale: true });
    // The first read is from before the player swapped the aspect in-game.
    const before = itemResponse({ capacity: 0, sockets: [BIG, 209, 203, 204, E_FRAGMENT] });
    // For a second after the repair, reads lag it like its answer does.
    const behind = itemResponse({ capacity: 0, sockets: [BIG, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT] });
    for (const s of behind.sockets.data.sockets.slice(2)) s.isVisible = s.isEnabled = false;
    const now = getItem.getMockImplementation()!;
    const insert = insertSocketPlugFree.getMockImplementation()!;
    let repaired = -Infinity;
    insertSocketPlugFree.mockImplementation(async (http, req) => {
      if (req.plug.plugItemHash === BIG) repaired = Date.now();
      return insert(http, req);
    });
    getItem.mockImplementation(async (...args) => (Date.now() - repaired < 1000 ? { Response: behind } : now(...args)));
    getItem.mockResolvedValueOnce({ Response: before });
    const out = await run([subclass([202, 203, 204])]);
    expect(real).toEqual([BIG, 202, 203, 204, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
  });

  test("one with no open slot is a failure, not left out silently", async () => {
    const real = fakeSubclass([SMALL, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { opens: { [SMALL]: 1, [BIG]: 2 } });
    const out = await run([subclass([202, 203, 204])]);
    expect(real).toEqual([BIG, 202, 203, E_FRAGMENT, E_FRAGMENT]);
    expect(out.failed).toEqual([[204, CLOSED_SOCKET_MESSAGE]]);
    expect(out.summary).toMatchObject({ sent: 4, inserted: 3, skipped: 1, failed: 0 });
  });

  test.each(POLICIES)("a read that lags as well gets a second look, seconds later (%s)", async (_, policy) => {
    const real = fakeSubclass([OLD, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { stale: true });
    const behind = itemResponse({ capacity: 0, sockets: [BIG, ...real.slice(1)] });
    for (const s of behind.sockets.data.sockets.slice(1)) s.isVisible = s.isEnabled = false;
    const now = getItem.getMockImplementation()!;
    let reads = 0;
    getItem.mockImplementation(async (...args) => (++reads === 2 ? { Response: behind } : now(...args)));
    const out = await run([subclass([202, 203, 204])], policy);
    expect(real).toEqual([BIG, 202, 203, 204, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
    expect(reads).toBe(3);
  });

  test("one Bungie took stays in, even if every answer still shows its socket closed", async () => {
    const real = fakeSubclass([SMALL, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    const insert = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (http, req) => {
      const answer = await insert(http, req);
      if (req.plug.plugItemHash === 204) answer.Response.item.sockets.data.sockets[3].isVisible = false;
      return answer;
    });
    getItem.mockResolvedValueOnce(await getItem()).mockRejectedValue(new Error("down"));
    const out = await run([subclass([202, 203, 204])], SINGLE_SNAPSHOT);
    expect(real).toEqual([BIG, 202, 203, 204, E_FRAGMENT]);
    expect(out.failed).toEqual([]);
  });

  test("one that went in and was then emptied behind a closed socket is a failure", async () => {
    fakeSubclass([BIG, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    const insert = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (http, req) => {
      const answer = await insert(http, req);
      if (req.plug.plugItemHash === 203) {
        Object.assign(answer.Response.item.sockets.data.sockets[1], { plugHash: E_FRAGMENT, isVisible: false });
      }
      return answer;
    });
    const out = await run([subclass([202, 203], 2)], SINGLE_SNAPSHOT);
    expect(out.failed).toEqual([[202, CLOSED_SOCKET_MESSAGE]]);
  });

  test("wait for the aspects even when the subclass can't be read", async () => {
    const real = fakeSubclass([BIG, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    getItem.mockRejectedValue(new Error("down"));
    // The page shows the aspect in place, so it's only sent to have Bungie confirm it.
    const { groups, ...rest } = subclass([202, 203]) as SubclassTarget;
    const out = await run([{ ...rest, groups: groups.map((g) => (g.kind === "aspect" ? { ...g, current: { 0: BIG } } : g)) }]);
    expect(out.sent).toEqual([BIG, 202, 203]);
    expect(real).toEqual([BIG, 202, 203, E_FRAGMENT, E_FRAGMENT]);
    expect(out.outcomes).toHaveLength(3);
  });

  test("a re-read only speaks for the fragment sockets", async () => {
    // Socket 4 is an ability: switched off in the aspect's answer, fine in a read that lags it.
    const real = fakeSubclass([SMALL, 202, E_FRAGMENT, 55, 301], { stale: true, opens: { [SMALL]: 1, [BIG]: 4 } });
    const insert = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (http, req) => {
      const answer = await insert(http, req);
      Object.assign(answer.Response.item.sockets.data.sockets[4], { plugHash: 302, isVisible: false });
      return answer;
    });
    const out = await run([subclass([202], 2)]);
    expect(real[0]).toBe(BIG);
    expect(out.items[SUBCLASS].sockets[4]).toMatchObject({ plugHash: 302, isVisible: false });
  });

  test("what a re-read shows isn't sent on as confirmed", async () => {
    fakeSubclass([SMALL, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { stale: true });
    const out = await run([subclass([202])], setSlotPolicy());
    expect(out.verificationError).toBeUndefined();
    expect(out.items[SUBCLASS].confirmed).toBeUndefined();
  });

  test("a closed slot is ignored when the loadout doesn't choose the aspects", async () => {
    // The page had three slots open; in-game the player has since gone down to one.
    fakeSubclass([SMALL, 202, 209, E_FRAGMENT, E_FRAGMENT]);
    const { groups, ...rest } = subclass([202]) as SubclassTarget;
    const out = await run([{ ...rest, groups: groups.filter((g) => g.kind === "fragment") }]);
    expect(out.outcomes).toEqual([]);
  });

  test("an aspect that went in still opens its slots when the next one is refused", async () => {
    // Two aspect sockets: the first opens all three slots, and its answer lags.
    const sockets = [SMALL, 90, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT];
    const answer = (open: number) => {
      const item = itemResponse({ capacity: 0, sockets });
      for (const s of item.sockets.data.sockets.slice(2 + open)) s.isVisible = s.isEnabled = false;
      return { item };
    };
    getItem.mockImplementation(async () => ({ Response: answer(sockets[0] === BIG ? 3 : 1).item }));
    insertSocketPlugFree.mockImplementation(async (_http, { plug }) => {
      if (plug.plugItemHash === 103) throw new BungieHttpError(200, "DestinySocketActionNotAllowed", 1678);
      sockets[plug.socketIndex] = plug.plugItemHash;
      return { Response: answer(plug.plugItemHash === BIG ? 1 : 3) };
    });
    const out = await run([{ kind: "subclass", itemInstanceId: SUBCLASS, groups: [
      { kind: "aspect", start: 0, count: 2, desired: [BIG, 103] },
      { kind: "fragment", start: 2, count: 3, desired: [202, 203, 204], emptyHash: E_FRAGMENT },
    ] }]);
    expect(sockets).toEqual([BIG, 90, 202, 203, 204]);
    expect(out.failed.map(([hash]) => hash)).toEqual([103]);
  });

  test("one past the loadout's own slots was already reported, so it isn't a failure here", async () => {
    fakeSubclass([BIG, 202, 203, 204, E_FRAGMENT]);
    const out = await run([subclass([202, 203, 204, 205])]);
    expect(out.outcomes).toEqual([]);
  });

  test("a refused aspect still lets in the fragments that fit", async () => {
    const real = fakeSubclass([SMALL, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT], { refuse: BIG });
    const out = await run([subclass([202, 203])]);
    expect(real[1]).toBe(202);
    expect(out.failed.map(([hash]) => hash)).toEqual([BIG, 203]);
  });

  test("a subclass that wasn't equipped has every pick reported as skipped", async () => {
    fakeSubclass([SMALL, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    const out = await run([subclass([202, 203])], SINGLE_APPLY, [{ itemInstanceId: SUBCLASS, ok: false, message: "In an activity" }]);
    expect(out.sent).toEqual([]);
    expect(out.outcomes.every((o) => o.skipped)).toBe(true);
    expect(out.failed.map(([hash]) => hash)).toEqual([BIG, 202, 203]);
  });
});

describe("a mod knocked off by a later insert", () => {
  const helmet: ApplyTargets["items"] = [{ kind: "armor", itemInstanceId: HELMET, sockets: [
    { index: 0, plug: 50, empty: 40 }, { index: 1, plug: SUPER_FONT, empty: E_HEAD },
  ] }];
  /** Putting in the font empties socket 0, `times` times over. */
  const knockOff = (sockets: number[], times: number) => {
    const real = { [HELMET]: { capacity: 10, sockets } };
    fakeBungie(real);
    const insert = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (...args) => {
      const { plug } = args[1];
      const answer = await insert(...args);
      if ((plug.plugItemHash === SUPER_FONT || times > 1) && times-- > 0) {
        real[HELMET].sockets[plug.socketIndex ? 0 : 1] = plug.socketIndex ? 40 : E_HEAD;
        return { Response: { item: itemResponse(real[HELMET]) } };
      }
      return answer;
    });
    return real[HELMET].sockets;
  };

  test.each(POLICIES)("goes back in (%s)", async (_, policy) => {
    const sockets = knockOff([50, E_HEAD], 1);
    const out = await run(helmet, policy);
    expect(sockets).toEqual([50, SUPER_FONT]);
    expect(out.failed).toEqual([]);
    expect(out.verificationError).toBeUndefined();
    expect(out.sent).toEqual([SUPER_FONT, 50]);
    // It was in place, and then it was inserted: counted once.
    expect(out.summary).toMatchObject({ sent: 2, inserted: 2, inPlace: 0 });
  });

  test.each([SINGLE_APPLY, SINGLE_SNAPSHOT])("is a failure when the two can't stay in together", async (policy) => {
    knockOff([50, E_HEAD], 5);
    const out = await run(helmet, policy);
    expect(out.failed).toEqual([[SUPER_FONT, DISPLACED_MESSAGE]]);
    // One repair pass, and one result per mod.
    expect(out.sent).toEqual([SUPER_FONT, 50]);
    expect(out.outcomes).toHaveLength(2);
  });

  test("isn't guessed at for a piece Bungie can't show", async () => {
    getItem.mockRejectedValue(new BungieHttpError(200, "DestinyItemNotFound", 1623));
    insertSocketPlugFree.mockRejectedValue(new BungieHttpError(200, "DestinySocketAlreadyHasPlug", 1679));
    const out = await run([{ kind: "armor", itemInstanceId: HELMET, sockets: [{ index: 0, plug: 50, empty: 40, current: 50 }] }]);
    expect(out.failed).toEqual([]);
    expect(out.sent).toEqual([50]);
  });
});
