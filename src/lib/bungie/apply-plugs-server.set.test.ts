import { SINGLE_APPLY, SINGLE_SNAPSHOT, setSlotPolicy } from "../loadouts/apply-policy";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BungieHttpError } from "./http";
import {
  getItem, insertSocketPlugFree, E_GEN, E_HEAD, MINOR_SUPER, MAJOR_SUPER,
  SUPER_FONT, POWERFUL_ATTRACTION, HELMET, CHARACTER, itemResponse, fakeBungie,
  http,
} from "./apply-plugs-fixtures";
const { applyPlugTargets, summarize } = await import("./apply-plugs-server");

describe("activity set snapshot verification", () => {
  const request = {
    http, membershipType: 3, membershipId: "123", characterId: CHARACTER, equip: [], policy: setSlotPolicy(),
  } as const;
  const targets = {
    items: [{ kind: "armor" as const, itemInstanceId: HELMET, sockets: [
      { index: 0, plug: MAJOR_SUPER, empty: E_GEN }, { index: 1, plug: SUPER_FONT, empty: E_HEAD },
      { index: 2, empty: E_HEAD },
    ] }],
    costs: { [MAJOR_SUPER]: 3, [MINOR_SUPER]: 1, [SUPER_FONT]: 3 },
  };
  beforeEach(() => {
    vi.useFakeTimers();
    getItem.mockReset();
    insertSocketPlugFree.mockReset();
  });

  test.each([false, true])("moves a free mod and preserves artifice and exotic tuning (repair=%s)", async repair => {
    // Free activity mod, artifice, tuning, and a locked exotic payment socket outside the targets.
    const real = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 80, 81, 82, 83] } };
    const lagged = repair ? { [HELMET]: { capacity: 10, sockets: [E_GEN, 80, E_HEAD, 81, 82, 83] } } : undefined;
    fakeBungie(real, { lagged, copyLimits: new Map([[80, 1]]) });
    const pending = applyPlugTargets({ ...request, targets: { costs: targets.costs, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [
        { index: 0, plug: MINOR_SUPER }, { index: 1, plug: 80, empty: E_HEAD }, { index: 2, empty: E_HEAD },
        { index: 3, empty: 91 }, { index: 4, empty: 92 },
      ],
    }] } });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.verificationError).toBeUndefined();
    expect(insertSocketPlugFree.mock.calls.map(([, r]) => r.plug.socketIndex)).toEqual(repair ? [0, 1, 2, 1] : [1, 2, 1, 0]);
    expect(real[HELMET].sockets).toEqual([MINOR_SUPER, 80, E_HEAD, 81, 82, 83]);
  });

  test.each([
    ["restore after a copy refusal", SINGLE_APPLY, true],
    ["leave the original alone", SINGLE_SNAPSHOT, false],
  ] as const)("failed free mod moves %s", async (_, policy, capped) => {
    const real = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 80] } };
    fakeBungie(real, { drop: new Map([[HELMET + ":1:80", 2]]), copyLimits: capped ? new Map([[80, 1]]) : undefined });
    const pending = applyPlugTargets({ ...request, policy, targets: { costs: {}, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [{ index: 1, plug: 80, empty: E_HEAD }, { index: 2, empty: E_HEAD }],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).outcomes.some(o => !o.result.ok)).toBe(true);
    expect(insertSocketPlugFree.mock.calls.map(([, r]) => r.plug.socketIndex)).toEqual(capped ? [1, 2, 1, 1, 2] : [1, 1]);
    expect(real[HELMET].sockets).toEqual([E_GEN, E_HEAD, 80]);
  });

  test("a sockets-only clear receipt showing the final swap frees room for a missing mod even if rereading fails", async () => {
    const a = SUPER_FONT, b = POWERFUL_ATTRACTION;
    const before = itemResponse({ capacity: 8, sockets: [MAJOR_SUPER, a, b] });
    const after = itemResponse({ capacity: 8, sockets: [E_GEN, b, a] });
    getItem.mockResolvedValueOnce({ Response: before }).mockRejectedValue(new Error("offline"));
    insertSocketPlugFree.mockResolvedValueOnce({ Response: { item: { sockets: after.sockets } } })
      .mockResolvedValue({ Response: { item: itemResponse({ capacity: 8, sockets: [MAJOR_SUPER, b, a] }) } });
    const pending = applyPlugTargets({ ...request, targets: { costs: { ...targets.costs, [b]: 2 }, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [
        { index: 0, plug: MAJOR_SUPER, empty: E_GEN }, { index: 1, plug: b, empty: E_HEAD }, { index: 2, plug: a, empty: E_HEAD },
      ],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toBeUndefined();
    expect(insertSocketPlugFree.mock.calls.map(([, r]) => r.plug.plugItemHash)).toEqual([E_HEAD, MAJOR_SUPER]);
  });

  test.each([
    [80, 81, 82], [MINOR_SUPER, SUPER_FONT, POWERFUL_ATTRACTION],
  ])("rotates unique mods %i, %i, %i with one known empty plug", async (a, b, c) => {
    const real = { [HELMET]: { capacity: 6, sockets: [E_GEN, a, b, c] } };
    fakeBungie(real, { copyLimits: new Map([[a, 1], [b, 1], [c, 1]]) });
    const costs = { ...targets.costs, [POWERFUL_ATTRACTION]: 2 };
    const onPlanned = vi.fn();
    const pending = applyPlugTargets({ ...request, onPlanned, targets: { costs, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [
        { index: 1, plug: b }, { index: 2, plug: c, empty: 91 }, { index: 3, plug: a },
      ],
    }] } });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.verificationError).toBeUndefined();
    expect(result.plan.plugs.map(p => p.plugItemHash)).toEqual([91, b, a, c]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(4);
    expect(real[HELMET].sockets).toEqual([E_GEN, b, c, a]);
    expect(onPlanned.mock.calls[0][0].plugs[0]).toEqual({
      kind: "armor", itemInstanceId: HELMET, socketIndex: 2, current: b, plugItemHash: 91, clear: true,
    });
  });

  test.each([MAJOR_SUPER, MINOR_SUPER])("a receipt keeps an inactive mod before clearing or retrying (stat %i)", async stat => {
    const before = itemResponse({ capacity: 10, sockets: [stat, 80, 81] });
    const after = itemResponse({ capacity: 10, sockets: [MINOR_SUPER, 81, 80] });
    after.sockets.data.sockets[1].isEnabled = false;
    getItem.mockResolvedValue({ Response: before });
    insertSocketPlugFree.mockResolvedValue({ Response: { item: after } });
    const pending = applyPlugTargets({ ...request, targets: { costs: targets.costs, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [
        { index: 0, plug: MINOR_SUPER }, { index: 1, plug: 81, empty: E_HEAD }, { index: 2, plug: 80, empty: E_HEAD },
      ],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toBeUndefined();
    expect(insertSocketPlugFree).toHaveBeenCalledOnce();
  });

  test("revisits an earlier in-place mod contradicted by the last response, without another read", async () => {
    const real = { [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, E_HEAD, E_HEAD] } };
    fakeBungie(real, { lagged: { [HELMET]: { capacity: 10, sockets: [MAJOR_SUPER, E_HEAD, E_HEAD] } } });
    const onPlanned = vi.fn();
    const pending = applyPlugTargets({ ...request, targets, onPlanned });
    await vi.runAllTimersAsync();
    const out = await pending;
    expect(out.verificationError).toBeUndefined();
    expect(onPlanned.mock.calls[0][0].plugs).toHaveLength(1);
    expect(out.plan.plugs).toHaveLength(2);
    expect(real[HELMET].sockets).toEqual([MAJOR_SUPER, SUPER_FONT, E_HEAD]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(2);
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  test("a missing read followed by already-there replies cannot confirm an unobserved leftover", async () => {
    getItem.mockRejectedValue(new Error("offline"));
    insertSocketPlugFree.mockRejectedValue(new BungieHttpError(200, "Already there", 1679));
    const pending = applyPlugTargets({ ...request, targets });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toBeTruthy();
  });

  test.each([1634, 1672, 5])("a refusal every insert would get (%i) ends the slot's mods", async code => {
    fakeBungie({ [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, E_HEAD] } });
    insertSocketPlugFree.mockRejectedValue(new BungieHttpError(500, "raw", code));
    const pending = applyPlugTargets({ ...request, targets });
    await vi.runAllTimersAsync();
    expect((await pending).outcomes).toMatchObject([{ result: { ok: false, code, blocked: true } }]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(code === 1672 ? 3 : 1);
  });

  test("logs the refusal that stopped a free mod's move", async () => {
    fakeBungie({ [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 80] } });
    insertSocketPlugFree.mockRejectedValueOnce(new BungieHttpError(500, "raw", 1676))
      .mockRejectedValue(new BungieHttpError(500, "raw", 1634));
    const pending = applyPlugTargets({ ...request, policy: SINGLE_APPLY, targets: { costs: {}, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [{ index: 1, plug: 80, empty: E_HEAD }, { index: 2, empty: E_HEAD }],
    }] } });
    await vi.runAllTimersAsync();
    const { plan, outcomes } = await pending;
    expect(outcomes).toMatchObject([{ recoveryFailed: true, result: { socketIndex: 1, plugItemHash: 80, code: 1634 } }]);
    expect(summarize(1, plan, outcomes).codes).toEqual({ 1634: 1 });
  });

  test("a mod that can't go back reports that refusal, not the move's", async () => {
    fakeBungie({ [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 80] } });
    const answer = insertSocketPlugFree.getMockImplementation()!;
    const codes = [1676, undefined, 1676, 1634];
    insertSocketPlugFree.mockImplementation(async (...args: unknown[]) => {
      const code = codes.shift();
      if (code) throw new BungieHttpError(500, "raw", code);
      return answer(...args);
    });
    const pending = applyPlugTargets({ ...request, policy: SINGLE_APPLY, targets: { costs: {}, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [{ index: 1, plug: 80, empty: E_HEAD }, { index: 2, empty: E_HEAD }],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).outcomes).toMatchObject([{ recoveryFailed: true, result: { socketIndex: 1, plugItemHash: 80, code: 1634,
      message: expect.stringMatching(/during an activity.*Couldn't restore the original mod/) } }]);
  });

  test("a throttled move still ends the slot's mods when the mod can't go back", async () => {
    fakeBungie({ [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 80] } });
    const answer = insertSocketPlugFree.getMockImplementation()!;
    const codes = [1676, undefined, 1672, 1672, 1672, 1676];
    insertSocketPlugFree.mockImplementation(async (...args: unknown[]) => {
      const code = codes.shift();
      if (code) throw new BungieHttpError(500, "raw", code);
      return answer(...args);
    });
    const pending = applyPlugTargets({ ...request, targets: { costs: { [MINOR_SUPER]: 1 }, items: [{
      kind: "armor", itemInstanceId: HELMET, sockets: [
        { index: 1, plug: 80, empty: E_HEAD }, { index: 2, empty: E_HEAD }, { index: 0, plug: MINOR_SUPER, empty: E_GEN },
      ],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).outcomes).toMatchObject([{ recoveryFailed: true, result: { plugItemHash: 80, code: 1672, blocked: true } }]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(6);
  });

  test("an ambiguous first insert invalidates earlier confirmation", async () => {
    const item = { sockets: [MINOR_SUPER, SUPER_FONT, E_HEAD].map(plugHash => ({ plugHash })), energy: { used: 4, capacity: 10 } };
    insertSocketPlugFree.mockRejectedValue(new Error("lost response"));
    const pending = applyPlugTargets({ ...request, targets, liveData: {
      live: new Map(), known: { [HELMET]: item }, protectedPlugs: new Set(),
    } });
    await vi.runAllTimersAsync();
    const out = await pending;
    expect(out.items[HELMET].confirmed).toBeUndefined();
    expect(out.verificationError).toBeTruthy();
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
  });

  test.each(["isEnabled", "isVisible"] as const)("keeps the matching armor mod when %s is false", async flag => {
    const before = itemResponse({ capacity: 10, sockets: [MAJOR_SUPER, E_HEAD, E_HEAD] });
    const after = itemResponse({ capacity: 10, sockets: [MAJOR_SUPER, SUPER_FONT, E_HEAD] });
    before.sockets.data.sockets[0][flag] = after.sockets.data.sockets[0][flag] = false;
    getItem.mockResolvedValue({ Response: before });
    insertSocketPlugFree.mockResolvedValue({ Response: { item: after } });
    const pending = applyPlugTargets({ ...request, targets });
    await vi.runAllTimersAsync();
    const out = await pending;
    expect(out.verificationError).toBeUndefined();
    expect(out.items[HELMET].sockets[0][flag]).toBe(false);
    expect(out.plan.plugs.map(p => p.socketIndex)).toEqual([1]);
    expect(insertSocketPlugFree).toHaveBeenCalledOnce();
  });

  test("a missing read never triggers a blind reinsert of a profile match", async () => {
    getItem.mockRejectedValue(new Error("offline"));
    const pending = applyPlugTargets({ ...request, targets: { ...targets, items: [{
      ...targets.items[0], sockets: [{ index: 0, plug: MAJOR_SUPER, current: MAJOR_SUPER }],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toContain("read");
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
  });

  test("a different hidden plug is left untouched and cannot verify as the requested mod", async () => {
    const item = itemResponse({ capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, E_HEAD] });
    item.sockets.data.sockets[0].isVisible = false;
    getItem.mockResolvedValue({ Response: item });
    expect((await applyPlugTargets({ ...request, targets })).verificationError).toContain("hidden");
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
  });

  test.each([false, true])("a newly inserted disabled mod fails verification (repair=%s)", async repair => {
    const initialMatch = itemResponse({ capacity: 10, sockets: [MAJOR_SUPER, E_HEAD, E_HEAD] });
    const changed = itemResponse({ capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, E_HEAD] });
    const after = itemResponse({ capacity: 10, sockets: [MAJOR_SUPER, SUPER_FONT, E_HEAD] });
    after.sockets.data.sockets[0].isEnabled = false;
    getItem.mockResolvedValue({ Response: repair ? initialMatch : changed });
    if (repair) insertSocketPlugFree.mockResolvedValueOnce({ Response: { item: changed } });
    insertSocketPlugFree.mockResolvedValueOnce({ Response: { item: after } });
    const pending = applyPlugTargets({ ...request, targets });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toContain("disabled");
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(repair ? 2 : 1);
  });

  test("an unexpected live shader is preserved even when the stale client protected a different one", async () => {
    fakeBungie({ [HELMET]: { capacity: 10, sockets: [700] } });
    const out = await applyPlugTargets({ ...request, targets: { costs: {}, items: [{
      kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 0, plug: 900, current: 800, protect: 800 }],
    }] } });
    expect(out.verificationError).toBeTruthy();
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
  });

  test("replans fragments after an aspect exposes the desired one", async () => {
    const before = itemResponse({ capacity: 0, sockets: [101, 91, 91] });
    before.sockets.data.sockets[1].isVisible = false;
    getItem.mockResolvedValue({ Response: before });
    insertSocketPlugFree.mockResolvedValue({ Response: { item: itemResponse({ capacity: 0, sockets: [102, 201, 91] }) } });
    const pending = applyPlugTargets({ ...request, targets: { costs: {}, items: [{
      kind: "subclass", itemInstanceId: HELMET, groups: [
        { kind: "aspect", start: 0, count: 1, desired: [102] },
        { kind: "fragment", start: 1, count: 2, desired: [201], clearUnused: true, emptyHash: 91 },
      ],
    }] } });
    await vi.runAllTimersAsync();
    expect((await pending).verificationError).toBeUndefined();
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
  });
});
