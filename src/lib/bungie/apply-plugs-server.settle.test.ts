// What an apply does once its first plan has run: fragments wait for the aspects that open
// their sockets, a mod knocked off along the way goes back in, and whatever still isn't
// there is a failure, so "Saved" is never said over a missing plug.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getItem, insertSocketPlugFree, E_HEAD, SUPER_FONT, HELMET, CHARACTER, itemResponse, fakeBungie, http } from "./apply-plugs-fixtures";
import { BungieHttpError } from "./http";
import { SINGLE_APPLY, SINGLE_SNAPSHOT, setSlotPolicy, type ApplyPolicy } from "../loadouts/apply-policy";
import type { ApplyTargets } from "../loadouts/apply-targets";
import type { ItemResult } from "./equip-server";

const { applyPlugTargets, CLOSED_SOCKET_MESSAGE, DISPLACED_MESSAGE } = await import("./apply-plugs-server");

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
  const replans: { dropped: number[]; added: number[] }[] = [];
  const hashes = (plugs: { plugItemHash: number }[]) => plugs.map((p) => p.plugItemHash);
  const pending = applyPlugTargets({
    http, membershipType: 3, membershipId: "123", characterId: CHARACTER, equip, policy, targets: { items, costs: {} },
    onReplanned: ({ dropped, added }) => replans.push({ dropped: hashes(dropped), added: hashes(added) }),
  });
  await vi.runAllTimersAsync();
  const out = await pending;
  return {
    ...out, replans,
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
    // The one the first plan could see gives way to the full list.
    expect(out.replans).toEqual([{ dropped: [202], added: [202, 203, 204] }]);
    expect(out.plan.plugs.map((p) => p.plugItemHash)).toEqual([BIG, 202, 203, 204]);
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
    const real = fakeSubclass([SMALL, 202, E_FRAGMENT, E_FRAGMENT, E_FRAGMENT]);
    // The first read is from before the player swapped the aspect in-game.
    const before = itemResponse({ capacity: 0, sockets: [BIG, 209, 203, 204, E_FRAGMENT] });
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
