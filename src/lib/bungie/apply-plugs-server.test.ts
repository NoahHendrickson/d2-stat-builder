// The socket half of applying a loadout, end to end: the client's planner and target
// builders (fed the page's possibly stale profile), then the server's live plan,
// inserts, and checks, against a fake Bungie that holds the real sockets and enforces
// armor energy the way Bungie does.
import type { HttpClient } from "bungie-api-ts/http";
import {
  getItem, insertSocketPlugFree, E_GEN, E_HEAD, E_CLASS, MINOR_SUPER,
  MAJOR_SUPER, SUPER_FONT, POWERFUL_ATTRACTION, CLASS_FONT, plugInfo,
  HELMET, CLOAK, CHARACTER, type Gear, clone,
  planPieces, fakeBungie, http,
} from "./apply-plugs-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { BungieHttpError } from "./http";
import type { PlugOutcome } from "./apply-plugs-server";
import type { ItemResult } from "./equip-server";
import { SINGLE_APPLY, SINGLE_SNAPSHOT, setSlotPolicy, type ApplyPolicy } from "../loadouts/apply-policy";

const { applyPlugTargets, readApplyLiveData, summarize, NOT_STUCK_MESSAGE, NOT_WORN_MESSAGE, UNCHECKED_MESSAGE } =
  await import("./apply-plugs-server");
const { withKnown } = await import("./live-items");
const { ApplyCancelledError } = await import("./equip-server");
const { planLoadoutPlugs } = await import("../loadouts/apply-plan");
const { armorTargets, plugCosts } = await import("../loadouts/apply-targets");
const { knownFor, socketsAfterApply } = await import("../loadouts/known-moves");

/** Plan on the client from `snapshot`, then run the server half against `real`. */
async function apply(
  snapshot: Gear,
  real: Gear,
  mods: number[],
  placements?: Record<string, Record<number, number>>,
  opts: { equip?: ItemResult[]; policy?: ApplyPolicy } = {},
) {
  const pieces = planPieces(snapshot);
  const clientPlan = planLoadoutPlugs({ pieces, modHashes: mods, plugInfo, placements });
  const armor = armorTargets(pieces, clientPlan);
  const events: string[] = [];
  const run = applyPlugTargets({
    http,
    membershipType: 3,
    membershipId: "4611686018400000000",
    characterId: CHARACTER,
    targets: { items: armor, costs: plugCosts(pieces, armor, plugInfo) },
    equip: opts.equip ?? [],
    policy: opts.policy,
    onProgress: (e) =>
      events.push(e.phase === "start" ? `start ${e.plug.plugItemHash}` : `${e.result.ok ? "ok" : "fail"} ${e.result.plugItemHash}`),
  });
  await vi.runAllTimersAsync();
  const { plan, outcomes, verificationError } = await run;
  return {
    verificationError,
    clientPlan,
    events,
    plan,
    results: outcomes.map((o) => o.result),
    summary: summarize(armor.length, plan, outcomes),
  };
}

const LOADOUT_MODS = [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT, POWERFUL_ATTRACTION, CLASS_FONT, CLASS_FONT];
/** What the mod editor saves: every mod pinned to its socket. */
const PINS = {
  [HELMET]: { 0: MINOR_SUPER, 1: SUPER_FONT, 2: SUPER_FONT, 3: SUPER_FONT },
  [CLOAK]: { 1: POWERFUL_ATTRACTION, 2: CLASS_FONT, 3: CLASS_FONT },
};
const APPLIED: Gear = {
  [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT] },
  [CLOAK]: { capacity: 8, sockets: [E_GEN, POWERFUL_ATTRACTION, CLASS_FONT, CLASS_FONT] },
};

beforeEach(() => {
  vi.useFakeTimers();
  getItem.mockReset();
  insertSocketPlugFree.mockReset();
});

describe("planning from live sockets (NoahHendrickson/d2-conflux-feedback#9)", () => {
  test("a stale profile no longer leaves mods off, a stat mod on the cloak, or a Super Font out", async () => {
    // The page's profile, from before the player changed mods in-game.
    const snapshot: Gear = {
      [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD] },
      [CLOAK]: { capacity: 8, sockets: [E_GEN, E_CLASS, CLASS_FONT, CLASS_FONT] },
    };
    // What the character really has: a Super Mod on the helmet, the minor one on the cloak.
    const real: Gear = {
      [HELMET]: { capacity: 10, sockets: [MAJOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD] },
      [CLOAK]: { capacity: 8, sockets: [MINOR_SUPER, E_CLASS, CLASS_FONT, CLASS_FONT] },
    };
    fakeBungie(real);
    const out = await apply(snapshot, real, LOADOUT_MODS, PINS);

    // The client's stale guess thought the helmet's stat mod was already right…
    expect(out.clientPlan.inPlace.map((p) => p.label)).toContain(`Minor Super Mod → ${HELMET}`);
    // …the server, reading live sockets, swaps it and clears the cloak's leftover first.
    expect(out.plan.plugs.map((p) => [p.itemInstanceId, p.socketIndex, p.plugItemHash])).toEqual([
      [HELMET, 0, MINOR_SUPER],
      [CLOAK, 0, E_GEN],
      [HELMET, 3, SUPER_FONT],
      [CLOAK, 1, POWERFUL_ATTRACTION],
    ]);
    expect(out.plan.plugs[1]).toMatchObject({ clear: true, current: MINOR_SUPER });
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(real).toEqual(APPLIED);
    expect(out.summary).toMatchObject({ sent: 4, inPlace: 4, inserted: 4, retried: 0, failed: 0, readFailed: 0 });
  });

  test("re-applying an applied loadout inserts nothing and reports every mod in place", async () => {
    const real = clone(APPLIED);
    fakeBungie(real);
    const out = await apply(clone(APPLIED), real, LOADOUT_MODS, PINS);
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
    expect(getItem).toHaveBeenCalledTimes(2);
    expect(out.plan.plugs).toEqual([]);
    expect(out.plan.inPlace).toHaveLength(LOADOUT_MODS.length);
    expect(out.results).toEqual([]);
  });

  test("a stale copy that shows nothing to do still gets the live leftovers fixed", async () => {
    // The page thinks the loadout is on; in-game the player has since swapped two mods.
    const real: Gear = {
      [HELMET]: { capacity: 10, sockets: [MAJOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD] },
      [CLOAK]: { capacity: 8, sockets: [MINOR_SUPER, POWERFUL_ATTRACTION, CLASS_FONT, CLASS_FONT] },
    };
    fakeBungie(real);
    const out = await apply(clone(APPLIED), real, LOADOUT_MODS, PINS);
    expect(out.clientPlan.plugs).toEqual([]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(real).toEqual(APPLIED);
  });

  test("an item Bungie won't return is planned from the client's copy, without trusting its \"in place\"", async () => {
    const real = clone(APPLIED);
    real[HELMET].sockets[3] = E_HEAD;
    const snapshot = clone(real);
    real[HELMET].sockets[0] = E_GEN; // changed in-game: the copy still shows the stat mod
    fakeBungie(real);
    const reads = getItem.getMockImplementation()!;
    getItem.mockImplementation(async (h: HttpClient, req: { itemInstanceId: string }) => {
      if (req.itemInstanceId === HELMET) throw new BungieHttpError(503, "SystemDisabled", 5);
      return reads(h, req);
    });
    const out = await apply(snapshot, real, LOADOUT_MODS, PINS);
    expect(out.plan.fromSnapshot).toEqual([HELMET]);
    expect(out.summary.readFailed).toBe(1);
    expect(out.plan.inPlace.every((p) => p.itemInstanceId !== HELMET)).toBe(true);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(real).toEqual(APPLIED);
  });

  test("a piece whose equip failed is read but not inserted: its mods in place stay in place", async () => {
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [E_GEN, SUPER_FONT, E_HEAD, E_HEAD] }, [CLOAK]: clone(APPLIED)[CLOAK] };
    fakeBungie(real);
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS, { equip: [{ itemInstanceId: HELMET, ok: false, message: "Vault is full" }] });
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
    expect(out.plan.inPlace).toContainEqual({ itemInstanceId: HELMET, socketIndex: 1, plugItemHash: SUPER_FONT });
    expect(out.results).toHaveLength(3);
    expect(out.results.every((r) => !r.ok && r.message === "Skipped — its armor piece wasn't equipped (Vault is full)")).toBe(true);
    expect(out.summary).toMatchObject({ skipped: 3, failed: 0 });
  });

  test("a cancel mid-way still leaves the outcomes so far for the log", async () => {
    const real = clone(APPLIED);
    real[HELMET].sockets = [E_GEN, SUPER_FONT, SUPER_FONT, E_HEAD];
    fakeBungie(real);
    const pieces = planPieces(clone(real));
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: LOADOUT_MODS, plugInfo, placements: PINS }));
    const outcomes = new Map<string, PlugOutcome>();
    let checks = 0;
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: armor, costs: plugCosts(pieces, armor, plugInfo) },
      equip: [],
      shouldStop: async () => ++checks > 1,
      outcomes,
    });
    const settled = run.then(() => undefined, (err: unknown) => err);
    await vi.runAllTimersAsync();
    expect(await settled).toBeInstanceOf(ApplyCancelledError);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
    expect([...outcomes.values()].map((o) => o.result.ok)).toEqual([true]);
  });
});

describe("moving pinned mods on one piece", () => {
  test("clears the source before moving a unique mod to an empty socket", async () => {
    const real = { [CLOAK]: { capacity: 2, sockets: [E_GEN, E_CLASS, POWERFUL_ATTRACTION] } };
    fakeBungie(real, { copyLimits: new Map([[POWERFUL_ATTRACTION, 1]]) });
    const out = await apply(clone(real), real, [POWERFUL_ATTRACTION], { [CLOAK]: { 1: POWERFUL_ATTRACTION } });
    expect(out.events).toEqual([`start ${E_CLASS}`, `ok ${E_CLASS}`, `start ${POWERFUL_ATTRACTION}`, `ok ${POWERFUL_ATTRACTION}`]);
    expect(real[CLOAK].sockets).toEqual([E_GEN, POWERFUL_ATTRACTION, E_CLASS]);
  });

  test("replaces the old copy before moving it, without a temporary clear", async () => {
    const real = { [CLOAK]: { capacity: 5, sockets: [E_GEN, E_CLASS, POWERFUL_ATTRACTION] } };
    fakeBungie(real, { copyLimits: new Map([[POWERFUL_ATTRACTION, 1]]) });
    const pins = { [CLOAK]: { 1: POWERFUL_ATTRACTION, 2: CLASS_FONT } };
    const out = await apply(clone(real), real, [POWERFUL_ATTRACTION, CLASS_FONT], pins);
    expect(out.results.map(r => [r.socketIndex, r.ok])).toEqual([[2, true], [1, true]]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(2);
    expect(real[CLOAK].sockets).toEqual([E_GEN, POWERFUL_ATTRACTION, CLASS_FONT]);
  });

  test("an impossible extra copy fails verification without displacing the installed one", async () => {
    const real = { [CLOAK]: { capacity: 10, sockets: [E_GEN, POWERFUL_ATTRACTION, E_CLASS] } };
    fakeBungie(real, { copyLimits: new Map([[POWERFUL_ATTRACTION, 1]]) });
    const out = await apply(clone(real), real, [POWERFUL_ATTRACTION, POWERFUL_ATTRACTION], undefined,
      { policy: setSlotPolicy() });
    expect(out.verificationError).toBeTruthy();
    expect(out.summary).toMatchObject({ failed: 1, codes: { 1676: 1 } });
    expect(real[CLOAK].sockets).toEqual([E_GEN, POWERFUL_ATTRACTION, E_CLASS]);
  });

  test("never retries a refused temporary clear over the final mod", async () => {
    const real = clone(APPLIED);
    real[CLOAK].sockets = [E_GEN, CLASS_FONT, POWERFUL_ATTRACTION, CLASS_FONT];
    fakeBungie(real);
    insertSocketPlugFree.mockRejectedValueOnce(new BungieHttpError(200, "DestinyFailedPlugInsertionRules", 1676));
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(out.results[0]).toMatchObject({ ok: false, plugItemHash: E_CLASS });
    expect(insertSocketPlugFree.mock.calls.filter(([, req]) => req.plug.plugItemHash === E_CLASS)).toHaveLength(1);
    expect(real).toEqual(APPLIED);
  });

  test.each([
    ["Equip", SINGLE_APPLY], ["Save in-game", SINGLE_SNAPSHOT], ["activity set", setSlotPolicy()],
  ] as const)("%s swaps two capped mods at full energy without a refused insert", async (_, policy) => {
    // The page already shows the target. Only the live read reveals the swap.
    const real = clone(APPLIED);
    real[CLOAK].sockets = [E_GEN, CLASS_FONT, POWERFUL_ATTRACTION, CLASS_FONT];
    fakeBungie(real, { copyLimits: new Map([[POWERFUL_ATTRACTION, 1], [CLASS_FONT, 2]]) });
    const out = await apply(clone(APPLIED), real, LOADOUT_MODS, PINS, { policy });
    expect(out.results.every(r => r.ok)).toBe(true);
    expect(out.verificationError).toBeUndefined();
    expect(real).toEqual(APPLIED);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(3);
    expect(out.plan.plugs[0]).toMatchObject({ clear: true, plugItemHash: E_CLASS });
    expect(out.plan.plugs.map(p => p.socketIndex)).not.toContain(3);
  });
});

describe("checking each insert stayed in", () => {
  const EMPTY_HELMET: Gear = {
    [HELMET]: { capacity: 10, sockets: [E_GEN, SUPER_FONT, SUPER_FONT, E_HEAD] },
    [CLOAK]: clone(APPLIED)[CLOAK],
  };
  const insertsOf = (hash: number) =>
    insertSocketPlugFree.mock.calls.filter((c) => c[1].plug.plugItemHash === hash).length;

  test("an insert that silently doesn't stick is retried once, then lands", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { drop: new Map([[`${HELMET}:3:${SUPER_FONT}`, 1]]) });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(insertsOf(SUPER_FONT)).toBe(2);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(out.summary).toMatchObject({ retried: 1, failed: 0, inserted: 2 });
    expect(real).toEqual(APPLIED);
    // The card never saw it "ok" before it was really in.
    expect(out.events.filter((e) => e.endsWith(` ${SUPER_FONT}`))).toEqual([
      `start ${SUPER_FONT}`,
      `start ${SUPER_FONT}`,
      `ok ${SUPER_FONT}`,
    ]);
  });

  test("one that never sticks gets one retry, then is reported failed with a reason", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { drop: new Map([[`${HELMET}:3:${SUPER_FONT}`, 99]]) });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(insertsOf(SUPER_FONT)).toBe(2);
    const failed = out.results.filter((r) => !r.ok);
    expect(failed).toEqual([
      { itemInstanceId: HELMET, socketIndex: 3, plugItemHash: SUPER_FONT, ok: false, message: NOT_STUCK_MESSAGE },
    ]);
    expect(out.summary).toMatchObject({ retried: 1, failed: 1, failedHashes: [SUPER_FONT] });
    expect(out.events).not.toContain(`ok ${SUPER_FONT}`);
  });

  test("without the item in Bungie's answer, a re-read does the checking", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { bareResponses: true, drop: new Map([[`${HELMET}:3:${SUPER_FONT}`, 99]]) });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    // One read to plan, then one after each insert: the stat mod, the font, its retry.
    expect(getItem.mock.calls.filter((c) => c[1].itemInstanceId === HELMET)).toHaveLength(4);
    expect(out.results.find((r) => r.plugItemHash === MINOR_SUPER)?.ok).toBe(true);
    expect(out.results.find((r) => r.plugItemHash === SUPER_FONT)).toMatchObject({ ok: false, message: NOT_STUCK_MESSAGE });
    // Counted once per plug, not per attempt.
    expect(out.summary.checked).toEqual({ response: 0, reread: 2, already: 0, unchecked: 0 });
  });

  test("a clear that doesn't stick is retried before the insert that needs it", async () => {
    // An artifact perk has to move: free it from socket 0, put 40 there, then 41 in socket 1.
    const ARTIFACT = "107";
    const real: Gear = { [ARTIFACT]: { capacity: 99, sockets: [41, 5] } };
    fakeBungie(real, { drop: new Map([[`${ARTIFACT}:0:5`, 1]]) });
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: {
        items: [{ kind: "artifact", itemInstanceId: ARTIFACT, sockets: [{ index: 0, empty: 5, plug: 40 }, { index: 1, empty: 5, plug: 41 }] }],
        costs: {},
      },
      equip: [],
    });
    await vi.runAllTimersAsync();
    const { outcomes } = await run;
    const out = { results: outcomes.map((o) => o.result) };
    expect(insertSocketPlugFree.mock.calls.map((c) => [c[1].plug.socketIndex, c[1].plug.plugItemHash])).toEqual([
      [0, 5],
      [0, 5],
      [0, 40],
      [1, 41],
    ]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(real[ARTIFACT].sockets).toEqual([40, 41]);
  });

  test("when Bungie can't show an insert, the retry's \"already has it\" confirms it", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { bareResponses: true });
    const reads = getItem.getMockImplementation()!;
    let calls = 0;
    getItem.mockImplementation(async (h: HttpClient, req: { itemInstanceId: string }) => {
      if (calls++ > 1) throw new BungieHttpError(503, "SystemDisabled", 5); // only the planning reads work
      return reads(h, req);
    });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(out.summary).toMatchObject({ retried: 2, checked: { response: 0, reread: 0, already: 2, unchecked: 0 } });
    expect(real).toEqual(APPLIED);
  });

  test("an insert that can't be checked at all is retried once, then failed, not called ok", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { bareResponses: true, drop: new Map([[`${HELMET}:3:${SUPER_FONT}`, 99]]) });
    const reads = getItem.getMockImplementation()!;
    let calls = 0;
    getItem.mockImplementation(async (h: HttpClient, req: { itemInstanceId: string }) => {
      if (calls++ > 1) throw new BungieHttpError(503, "SystemDisabled", 5);
      return reads(h, req);
    });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(insertsOf(SUPER_FONT)).toBe(2);
    expect(out.results.find((r) => r.plugItemHash === SUPER_FONT)).toMatchObject({ ok: false, message: UNCHECKED_MESSAGE });
    expect(out.summary.checked.unchecked).toBe(1);
  });

  test("a retry that can't go out leaves an unchecked insert unchecked, not failed for the retry's reason", async () => {
    const real = clone(EMPTY_HELMET);
    fakeBungie(real, { bareResponses: true });
    const inserts = insertSocketPlugFree.getMockImplementation()!;
    let fonts = 0;
    insertSocketPlugFree.mockImplementation(async (h: HttpClient, req: { plug: { plugItemHash: number } }) => {
      if (req.plug.plugItemHash === SUPER_FONT && ++fonts === 2) throw new BungieHttpError(200, "DestinyCannotPerformActionAtThisLocation", 1671);
      return inserts(h, req);
    });
    const reads = getItem.getMockImplementation()!;
    let calls = 0;
    getItem.mockImplementation(async (h: HttpClient, req: { itemInstanceId: string }) => {
      if (calls++ > 1) throw new BungieHttpError(503, "SystemDisabled", 5);
      return reads(h, req);
    });
    const out = await apply(clone(real), real, LOADOUT_MODS, PINS);
    expect(out.results.find((r) => r.plugItemHash === SUPER_FONT)).toMatchObject({ ok: false, message: UNCHECKED_MESSAGE });
  });

  test("a real error is reported as is, not retried", async () => {
    const real = clone(EMPTY_HELMET);
    const snapshot = clone(real);
    real[HELMET].capacity = 8; // 1 + 3 + 3 + 3 won't fit
    fakeBungie(real);
    const out = await apply(snapshot, real, LOADOUT_MODS, PINS);
    expect(out.plan.overEnergy).toEqual([HELMET]);
    expect(insertsOf(SUPER_FONT)).toBe(1);
    expect(out.summary).toMatchObject({ retried: 0, failed: 1, codes: { 1676: 1 } });
  });
});

describe("fashion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getItem.mockReset();
    insertSocketPlugFree.mockReset();
  });

  test.each([false, true])("a protected shader is kept and blocks only a snapshot (saving %s)", async saving => {
    const COBALT = 3110332187;
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, COBALT, 0] } };
    fakeBungie(real);
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      policy: saving ? SINGLE_SNAPSHOT : undefined,
      targets: {
        items: [{ kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 2, plug: 900 }, { index: 3, plug: 901 }] }],
        costs: {},
      },
      equip: [],
    });
    await vi.runAllTimersAsync();
    // Bungie's settings can't be read here, so the known list (Cobalt Clash among them) is used.
    const { plan, outcomes, verificationError } = await run;
    expect(verificationError).toBe(saving ? "A protected shader would be lost" : undefined);
    expect(plan.kept.map((p) => [p.plugItemHash, p.current])).toEqual([[900, COBALT]]);
    expect(outcomes.map((o) => [o.result.plugItemHash, o.result.ok])).toEqual([[901, true]]);
    expect(summarize(1, plan, outcomes)).toMatchObject({ sent: 1, kept: 1, failed: 0 });
    expect(real[HELMET].sockets).toEqual([E_GEN, E_HEAD, COBALT, 901]);
    expect(insertSocketPlugFree).toHaveBeenCalledTimes(1);
  });

  test("fashion on a piece whose equip failed is skipped", async () => {
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 0] } };
    fakeBungie(real);
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: [{ kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 2, plug: 900 }] }], costs: {} },
      policy: SINGLE_SNAPSHOT,
      equip: [{ itemInstanceId: HELMET, ok: false, message: "Vault full" }],
    });
    await vi.runAllTimersAsync();
    const { outcomes, verificationError } = await run;
    expect(verificationError).toBeUndefined();
    expect(outcomes[0].result.message).toBe("Skipped — its armor piece wasn't equipped (Vault full)");
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
  });

  // An outfit is planned on the page's copy of what's worn. A helmet taken off in-game
  // since then still takes inserts (it's on the character), and the card said "done".
  test("fashion on a piece the character took off isn't sent or shown in place, and says why", async () => {
    // Socket 3 already holds the outfit's shader: on a piece not worn, that isn't "in place".
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 0, 901] } };
    fakeBungie(real, { takenOff: new Set([HELMET]) });
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: {
        items: [{ kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 2, plug: 900 }, { index: 3, plug: 901 }] }],
        costs: {},
      },
      equip: [],
    });
    await vi.runAllTimersAsync();
    const { plan, outcomes } = await run;
    expect(plan.inPlace).toEqual([]);
    expect(plan.kept).toEqual([]);
    expect(outcomes.map((o) => o.result)).toEqual([
      { itemInstanceId: HELMET, socketIndex: 2, plugItemHash: 900, ok: false, message: NOT_WORN_MESSAGE },
      { itemInstanceId: HELMET, socketIndex: 3, plugItemHash: 901, ok: false, message: NOT_WORN_MESSAGE },
    ]);
    expect(summarize(1, plan, outcomes)).toMatchObject({ skipped: 2, inserted: 0, inPlace: 0 });
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
    expect(real[HELMET].sockets).toEqual([E_GEN, E_HEAD, 0, 901]);
  });

  test("a piece this apply just equipped is dressed even if the read lags the equip", async () => {
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [E_GEN, E_HEAD, 0, 0] } };
    fakeBungie(real, { takenOff: new Set([HELMET]) });
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: [{ kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 2, plug: 900 }] }], costs: {} },
      equip: [{ itemInstanceId: HELMET, ok: true }],
    });
    await vi.runAllTimersAsync();
    const { outcomes } = await run;
    expect(outcomes.map((o) => o.result.ok)).toEqual([true]);
    expect(real[HELMET].sockets[2]).toBe(900);
  });

  test("mods still go on a piece that isn't equipped: only fashion dresses what's worn", async () => {
    const real = clone({ [HELMET]: APPLIED[HELMET] });
    real[HELMET].sockets[1] = E_HEAD;
    fakeBungie(real, { takenOff: new Set([HELMET]) });
    const pieces = planPieces(real);
    const placements = { [HELMET]: { 1: SUPER_FONT } };
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: [SUPER_FONT], plugInfo, placements }));
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: armor, costs: plugCosts(pieces, armor, plugInfo) },
      equip: [],
    });
    await vi.runAllTimersAsync();
    const { outcomes } = await run;
    expect(outcomes.length).toBeGreaterThan(0);
    expect(outcomes.filter((o) => !o.result.ok || o.skipped)).toEqual([]);
    expect(real[HELMET].sockets[1]).toBe(SUPER_FONT);
  });
});

describe("live item snapshots and pre-fetched reads", () => {
  test("reuses pre-fetched liveData without re-reading and returns post-insert sockets and energy", async () => {
    const real: Gear = {
      [HELMET]: { capacity: 10, sockets: [E_GEN, SUPER_FONT, SUPER_FONT, E_HEAD] },
      [CLOAK]: clone(APPLIED)[CLOAK],
    };
    fakeBungie(real);
    const pieces = planPieces(clone(real));
    const clientPlan = planLoadoutPlugs({ pieces, modHashes: LOADOUT_MODS, plugInfo, placements: PINS });
    const armor = armorTargets(pieces, clientPlan);
    const targets = { items: armor, costs: plugCosts(pieces, armor, plugInfo) };
    const liveData = await readApplyLiveData({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets,
    });
    expect(getItem).toHaveBeenCalledTimes(2);
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets,
      equip: [],
      liveData,
    });
    await vi.runAllTimersAsync();
    const out = await run;
    expect(getItem).toHaveBeenCalledTimes(2);
    expect(out.items[HELMET].sockets.map((s) => s.plugHash)).toEqual([
      MINOR_SUPER,
      SUPER_FONT,
      SUPER_FONT,
      SUPER_FONT,
    ]);
    expect(out.items[HELMET].energy).toEqual({ capacity: 10, used: 10 });
  });

  test("re-reads energy when an armor insert response omits instance data", async () => {
    const real: Gear = {
      [HELMET]: { capacity: 10, sockets: [E_GEN, SUPER_FONT, SUPER_FONT, E_HEAD] },
      [CLOAK]: clone(APPLIED)[CLOAK],
    };
    fakeBungie(real);
    insertSocketPlugFree.mockImplementation(
      async (_http: HttpClient, req: { itemId: string; plug: { socketIndex: number; plugItemHash: number } }) => {
        const piece = real[req.itemId];
        piece.sockets[req.plug.socketIndex] = req.plug.plugItemHash;
        // Return sockets WITHOUT instance.data.energy — recordLive must re-read energy.
        return {
          Response: {
            item: {
              sockets: { data: { sockets: piece.sockets.map((plugHash) => ({ plugHash })) } },
            },
          },
          ErrorCode: 1,
        };
      },
    );
    const pieces = planPieces(clone(real));
    const clientPlan = planLoadoutPlugs({ pieces, modHashes: LOADOUT_MODS, plugInfo, placements: PINS });
    const armor = armorTargets(pieces, clientPlan);
    const targets = { items: armor, costs: plugCosts(pieces, armor, plugInfo) };
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets,
      equip: [],
    });
    await vi.runAllTimersAsync();
    const out = await run;
    expect(out.items[HELMET].energy).toEqual({ capacity: 10, used: 10 });
  });

  test("returns raw LiveItem sockets (preserving visibility/enabled flags) for artifact and subclass", async () => {
    const ARTIFACT = "201";
    const SUBCLASS = "202";
    getItem.mockImplementation(async (_http: HttpClient, req: { itemInstanceId: string }) => {
      if (req.itemInstanceId === ARTIFACT) {
        return {
          Response: {
            characterId: CHARACTER,
            sockets: { data: { sockets: [{ plugHash: 40 }, { plugHash: 5 }] } },
            instance: { data: { isEquipped: true } },
          },
          ErrorCode: 1,
        };
      }
      return {
        Response: {
          characterId: CHARACTER,
          sockets: {
            data: {
              sockets: [
                { plugHash: 100, isVisible: true, isEnabled: true },
                { plugHash: 101, isVisible: false, isEnabled: false },
              ],
            },
          },
          instance: { data: { isEquipped: true } },
        },
        ErrorCode: 1,
      };
    });
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: {
        items: [
          {
            kind: "artifact",
            itemInstanceId: ARTIFACT,
            sockets: [
              { index: 0, empty: 5, plug: 40 },
              { index: 1, empty: 5 },
            ],
          },
          {
            kind: "subclass",
            itemInstanceId: SUBCLASS,
            groups: [{ kind: "super", start: 0, count: 1, desired: [100] }],
          },
        ],
        costs: {},
      },
      equip: [],
    });
    await vi.runAllTimersAsync();
    const out = await run;
    expect(out.items[ARTIFACT]).toEqual({ sockets: [{ plugHash: 40 }, { plugHash: 5 }] });
    expect(out.items[SUBCLASS]).toEqual({
      sockets: [
        { plugHash: 100, isVisible: true, isEnabled: true },
        { plugHash: 101, isVisible: false, isEnabled: false },
      ],
    });
  });
});

describe("a slot planned right after another slot changed the same piece", () => {
  // An activity set's slots often share armor. Bungie's GetItem lags an insert by a few
  // seconds, so the next slot's read still shows the mods from before the last one.
  const SLOT_A_PINS = { [HELMET]: { 0: MAJOR_SUPER, 1: SUPER_FONT, 2: SUPER_FONT } };
  const SLOT_B_PINS = { [HELMET]: { 0: MINOR_SUPER, 1: SUPER_FONT, 2: SUPER_FONT, 3: SUPER_FONT } };
  /** Before the run: what GetItem keeps answering with while it lags. */
  const BEFORE: Gear = { [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD] } };
  /** Slot B's mods fill the helmet's energy exactly (1 + 3 + 3 + 3 of 10). */
  const SLOT_B: Gear = { [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT] } };

  /** One slot's server half: targets planned on the client from `snapshot`, plus `known`. */
  async function runSlot(
    snapshot: Gear,
    mods: number[],
    placements: Record<string, Record<number, number>>,
    known?: ReturnType<typeof socketsAfterApply>,
  ) {
    const pieces = planPieces(snapshot);
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: mods, plugInfo, placements }));
    const targets = { items: armor, costs: plugCosts(pieces, armor, plugInfo) };
    const ids = { http, membershipType: 3, membershipId: "4611686018400000000", characterId: CHARACTER };
    const liveData = { ...(await readApplyLiveData({ ...ids, targets })), known: knownFor(known, targets) };
    const run = applyPlugTargets({ ...ids, targets, liveData, equip: [] });
    await vi.runAllTimersAsync();
    const out = await run;
    return { ...out, liveData, results: out.outcomes.map((o) => o.result), summary: summarize(armor.length, out.plan, out.outcomes) };
  }

  test("planned from a lagging read, the next slot skips a mod and runs out of energy (the bug)", async () => {
    const real = clone(BEFORE);
    fakeBungie(real, { lagged: clone(BEFORE) });
    await runSlot(clone(BEFORE), [MAJOR_SUPER, SUPER_FONT, SUPER_FONT], SLOT_A_PINS);
    expect(real[HELMET].sockets).toEqual([MAJOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD]);

    const b = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT], SLOT_B_PINS);
    // The read still shows the Minor Super Mod, so it counts as in place and the Super
    // Mod stays; then the font has no room for it.
    expect(b.plan.inPlace).toContainEqual({ itemInstanceId: HELMET, socketIndex: 0, plugItemHash: MINOR_SUPER });
    expect(b.summary).toMatchObject({ failed: 1, codes: { 1676: 1 } });
    expect(real).not.toEqual(SLOT_B);
  });

  test("with the first slot's confirmed state, the next slot lands every mod", async () => {
    const real = clone(BEFORE);
    fakeBungie(real, { lagged: clone(BEFORE) });
    const a = await runSlot(clone(BEFORE), [MAJOR_SUPER, SUPER_FONT, SUPER_FONT], SLOT_A_PINS);
    expect(a.items[HELMET]).toMatchObject({
      confirmed: true,
      energy: { capacity: 10, used: 9 },
    });
    const known = socketsAfterApply(new Map(), a.items);

    const b = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT], SLOT_B_PINS, known);
    expect(b.liveData.known?.[HELMET]?.sockets.map((s) => s.plugHash)).toEqual([MAJOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD]);
    // The Super Mod comes out first (it frees energy), then the font goes in.
    expect(b.plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [0, MINOR_SUPER],
      [3, SUPER_FONT],
    ]);
    expect(b.results.every((r) => r.ok)).toBe(true);
    expect(real).toEqual(SLOT_B);
    expect(b.items[HELMET]).toMatchObject({ confirmed: true, energy: { capacity: 10, used: 10 } });
  });

  test("a set restores a full piece after a sockets-only mod move despite stale sockets and energy", async () => {
    const full = clone(APPLIED)[CLOAK];
    const real = { [CLOAK]: clone(APPLIED)[CLOAK] };
    fakeBungie(real, { lagged: clone(real), copyLimits: new Map([[POWERFUL_ATTRACTION, 1], [CLASS_FONT, 2]]) });
    const insert = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (...args) => {
      const { Response: { item } } = await insert(...args);
      return { Response: { item: { sockets: item.sockets } }, ErrorCode: 1 };
    });

    let known: ReturnType<typeof socketsAfterApply> = new Map();
    for (const sockets of [[E_GEN, E_CLASS, POWERFUL_ATTRACTION, CLASS_FONT], full.sockets]) {
      const pieces = planPieces(clone(real));
      const pins: Record<number, number> = { 2: sockets[2], 3: sockets[3] };
      if (sockets[1] !== E_CLASS) pins[1] = sockets[1];
      const armor = armorTargets(pieces, { assigned: { [CLOAK]: pins } });
      const targets = { items: armor, costs: plugCosts(pieces, armor, plugInfo) };
      const ids = { http, membershipType: 3, membershipId: "123", characterId: CHARACTER };
      const liveData = { ...(await readApplyLiveData({ ...ids, targets })), known: knownFor(known, targets) };
      const run = applyPlugTargets({ ...ids, targets, liveData, equip: [], policy: setSlotPolicy() });
      await vi.runAllTimersAsync();
      const out = await run;
      expect(out.verificationError).toBeUndefined();
      expect(real[CLOAK].sockets).toEqual(sockets);
      expect(out.items[CLOAK]).toMatchObject({ confirmed: true });
      expect(out.items[CLOAK].energy).toBeUndefined();
      known = socketsAfterApply(known, out.items);
    }
  });

  test("a confirmed state with nothing to insert stays confirmed; a lagging read never is", async () => {
    const real = clone(SLOT_B);
    fakeBungie(real, { lagged: clone(BEFORE) });
    const fromRead = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT], { [HELMET]: { 0: MINOR_SUPER, 1: SUPER_FONT, 2: SUPER_FONT } });
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
    expect(fromRead.items[HELMET].confirmed).toBeUndefined();

    const known = socketsAfterApply(new Map(), {
      [HELMET]: { sockets: SLOT_B[HELMET].sockets.map((plugHash) => ({ plugHash })), energy: { capacity: 10, used: 10 }, confirmed: true },
    });
    const fromKnown = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT], SLOT_B_PINS, known);
    expect(insertSocketPlugFree).not.toHaveBeenCalled();
    expect(fromKnown.plan.inPlace).toHaveLength(4);
    expect(fromKnown.items[HELMET].confirmed).toBe(true);
  });

  test("only confirmed states of targeted items are sent as known", () => {
    const known = socketsAfterApply(new Map(), {
      [HELMET]: { sockets: [{ plugHash: MINOR_SUPER }] },
      [CLOAK]: { sockets: [{ plugHash: E_GEN }], confirmed: true },
    });
    const targets = (...ids: string[]) => ({ items: ids.map((id) => ({ kind: "armor" as const, itemInstanceId: id, sockets: [] })) });
    expect(knownFor(known, targets(HELMET))).toBeUndefined();
    expect(knownFor(known, targets(HELMET, CLOAK))).toEqual({ [CLOAK]: { sockets: [{ plugHash: E_GEN }], confirmed: true } });
  });

  test("a known state is planned from, with the read's energy when it has none and the read's worn", () => {
    const read = { sockets: [{ plugHash: 1 }], energy: { capacity: 10, used: 1 }, worn: false };
    const live = new Map([[HELMET, read], [CLOAK, read]]);
    const merged = withKnown(live, {
      [HELMET]: { sockets: [{ plugHash: 2 }] },
      [CLOAK]: { sockets: [{ plugHash: 3 }], energy: { capacity: 10, used: 4 } },
    });
    expect(merged.get(HELMET)).toEqual({ sockets: [{ plugHash: 2 }], energy: { capacity: 10, used: 1 }, worn: false });
    expect(merged.get(CLOAK)).toEqual({ sockets: [{ plugHash: 3 }], energy: { capacity: 10, used: 4 }, worn: false });
  });

  test("energy worked out from an unpriced plug isn't confirmed; the piece is re-read", async () => {
    // The insert answers with sockets only, after a confirmed state: the cost table has no
    // price for the Super Mod coming out, so the energy left can't be told for sure.
    const real = clone(SLOT_B);
    real[HELMET].sockets[0] = MAJOR_SUPER;
    real[HELMET].sockets[3] = E_HEAD;
    fakeBungie(real);
    insertSocketPlugFree.mockImplementation(async (_h: HttpClient, req: { plug: { socketIndex: number; plugItemHash: number } }) => {
      real[HELMET].sockets[req.plug.socketIndex] = req.plug.plugItemHash;
      const sockets = real[HELMET].sockets.map((plugHash) => ({ plugHash }));
      return { Response: { item: { characterId: CHARACTER, sockets: { data: { sockets } } } }, ErrorCode: 1 };
    });
    const pieces = planPieces(clone(real));
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: [MINOR_SUPER, SUPER_FONT, SUPER_FONT], plugInfo, placements: { [HELMET]: { 0: MINOR_SUPER, 1: SUPER_FONT, 2: SUPER_FONT } } }));
    const costs = plugCosts(pieces, armor, plugInfo);
    const known = { [HELMET]: { sockets: real[HELMET].sockets.map((plugHash) => ({ plugHash })), energy: { capacity: 10, used: 9 } } };
    const ids = { http, membershipType: 3, membershipId: "4611686018400000000", characterId: CHARACTER };
    const priced = async (table: Record<number, number>) => {
      getItem.mockClear();
      const liveData = { ...(await readApplyLiveData({ ...ids, targets: { items: armor, costs: table } })), known };
      const run = applyPlugTargets({ ...ids, targets: { items: armor, costs: table }, liveData, equip: [] });
      await vi.runAllTimersAsync();
      return run;
    };
    const sure = await priced(costs);
    expect(sure.items[HELMET]).toMatchObject({ confirmed: true, energy: { capacity: 10, used: 7 } });
    real[HELMET].sockets[0] = MAJOR_SUPER;
    const unpriced = { ...costs };
    delete unpriced[MAJOR_SUPER];
    const unsure = await priced(unpriced);
    expect(unsure.items[HELMET].confirmed).toBeUndefined();
    expect(getItem).toHaveBeenCalledTimes(2); // the planning read, then the energy re-read
  });

  test("\"already has that plug\" against a confirmed state leaves the result unconfirmed", async () => {
    // Changed in-game after the run confirmed it: socket 3 already holds the font.
    const real = clone(SLOT_B);
    fakeBungie(real);
    const known = socketsAfterApply(new Map(), {
      [HELMET]: { sockets: BEFORE[HELMET].sockets.map((plugHash) => ({ plugHash })), energy: { capacity: 10, used: 7 }, confirmed: true },
    });
    const out = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT], SLOT_B_PINS, known);
    expect(out.summary).toMatchObject({ failed: 0, checked: { already: 1 } });
    expect(out.items[HELMET].confirmed).toBeUndefined();
    expect(out.items[HELMET].sockets.map((s) => s.plugHash)).toEqual(SLOT_B[HELMET].sockets);
  });

  test("a cosmetic answer without energy doesn't confirm energy carried over from a lagging read", async () => {
    const SHADER = 900;
    const real: Gear = { [HELMET]: { capacity: 10, sockets: [MINOR_SUPER, SUPER_FONT, SUPER_FONT, E_HEAD, 800] } };
    fakeBungie(real, { lagged: clone(real) });
    insertSocketPlugFree.mockImplementation(async (_h: HttpClient, req: { plug: { socketIndex: number; plugItemHash: number } }) => {
      real[HELMET].sockets[req.plug.socketIndex] = req.plug.plugItemHash;
      const sockets = real[HELMET].sockets.map((plugHash) => ({ plugHash }));
      return { Response: { item: { characterId: CHARACTER, sockets: { data: { sockets } } } }, ErrorCode: 1 };
    });
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: [{ kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 4, plug: SHADER, current: 800 }] }], costs: {} },
      equip: [],
      policy: setSlotPolicy(),
    });
    await vi.runAllTimersAsync();
    const { outcomes, items } = await run;
    expect(outcomes.map((o) => o.result.ok)).toEqual([true]);
    expect(items[HELMET].energy).toBeUndefined();
    const ids = { http, membershipType: 3, membershipId: "4611686018400000000", characterId: CHARACTER };
    let known = socketsAfterApply(new Map(), items);
    for (const [mod, shader] of [[MAJOR_SUPER, SHADER], [MINOR_SUPER, 800]]) {
      const targets = { items: [
        { kind: "armor" as const, itemInstanceId: HELMET, sockets: [{ index: 0, plug: mod, empty: E_GEN }] },
        { kind: "cosmetic" as const, itemInstanceId: HELMET, sockets: [{ index: 4, plug: shader, current: SHADER }] },
      ], costs: { [MINOR_SUPER]: 1, [MAJOR_SUPER]: 3 } };
      const liveData = { ...(await readApplyLiveData({ ...ids, targets })), known: knownFor(known, targets) };
      const slot = applyPlugTargets({ ...ids, targets, liveData, equip: [], policy: setSlotPolicy() });
      await vi.runAllTimersAsync();
      const result = await slot;
      expect(result.verificationError).toBeUndefined();
      expect(real[HELMET].sockets).toEqual([mod, SUPER_FONT, SUPER_FONT, E_HEAD, shader]);
      expect(result.items[HELMET].energy).toBeUndefined();
      known = socketsAfterApply(known, result.items);
    }
  });

  test.each([
    ["its retry can't be shown either", false],
    ["its retry can't go out", true],
  ])("an accepted insert that can't be shown in leaves the piece unconfirmed when %s", async (_case, retryRefused) => {
    const real = clone(BEFORE);
    fakeBungie(real, { bareResponses: true, drop: new Map([[`${HELMET}:3:${SUPER_FONT}`, 99]]) });
    const inserts = insertSocketPlugFree.getMockImplementation()!;
    let sends = 0;
    insertSocketPlugFree.mockImplementation(async (h: HttpClient, req: unknown) => {
      if (retryRefused && ++sends === 2) throw new BungieHttpError(200, "DestinyCannotPerformActionAtThisLocation", 1671);
      return inserts(h, req);
    });
    const reads = getItem.getMockImplementation()!;
    let calls = 0;
    getItem.mockImplementation(async (h: HttpClient, req: { itemInstanceId: string }) => {
      if (calls++ > 0) throw new BungieHttpError(503, "SystemDisabled", 5); // only the planning read works
      return reads(h, req);
    });
    const known = socketsAfterApply(new Map(), {
      [HELMET]: { sockets: BEFORE[HELMET].sockets.map((plugHash) => ({ plugHash })), energy: { capacity: 10, used: 7 }, confirmed: true },
    });
    const out = await runSlot(clone(BEFORE), [MINOR_SUPER, SUPER_FONT, SUPER_FONT, SUPER_FONT], SLOT_B_PINS, known);
    expect(out.results).toEqual([expect.objectContaining({ socketIndex: 3, ok: false, message: UNCHECKED_MESSAGE })]);
    expect(out.items[HELMET].confirmed).toBeUndefined();
  });

  test("an armor insert refused for energy goes again after the piece's later inserts free it", async () => {
    // The cloak's last socket really holds a Class Font (3); the lagging read shows it empty,
    // so swapping it for Powerful Attraction (2) looks like it uses energy and runs last.
    const real: Gear = { [CLOAK]: { capacity: 8, sockets: [E_GEN, E_CLASS, CLASS_FONT, CLASS_FONT] } };
    const lagged: Gear = { [CLOAK]: { capacity: 8, sockets: [E_GEN, E_CLASS, CLASS_FONT, E_CLASS] } };
    fakeBungie(real, { lagged });
    const pins = { [CLOAK]: { 1: CLASS_FONT, 2: CLASS_FONT, 3: POWERFUL_ATTRACTION } };
    const events: string[] = [];
    const pieces = planPieces(clone(lagged));
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: [CLASS_FONT, CLASS_FONT, POWERFUL_ATTRACTION], plugInfo, placements: pins }));
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: armor, costs: plugCosts(pieces, armor, plugInfo) },
      equip: [],
      onProgress: (e) => events.push(e.phase === "start" ? `start ${e.plug.socketIndex}` : `${e.result.ok ? "ok" : "fail"} ${e.result.socketIndex}`),
    });
    await vi.runAllTimersAsync();
    const { plan, outcomes } = await run;
    expect(plan.plugs.map((p) => p.socketIndex)).toEqual([1, 3]);
    expect(insertSocketPlugFree.mock.calls.map((c) => c[1].plug.socketIndex)).toEqual([1, 3, 1]);
    expect(outcomes.map((o) => [o.result.socketIndex, o.result.ok, o.deferred])).toEqual([
      [1, true, true],
      [3, true, undefined],
    ]);
    // The refusal still shows in the log line.
    expect(summarize(armor.length, plan, outcomes)).toMatchObject({ deferred: 1, retried: 0, failed: 0 });
    expect(real[CLOAK].sockets).toEqual([E_GEN, CLASS_FONT, CLASS_FONT, POWERFUL_ATTRACTION]);
    // The refused insert isn't shown failed in between.
    expect(events).toEqual(["start 1", "start 3", "ok 3", "start 1", "ok 1"]);
  });

  test("it isn't sent again when nothing else went in on the piece", async () => {
    const real: Gear = { [CLOAK]: { capacity: 8, sockets: [E_GEN, E_CLASS, CLASS_FONT, CLASS_FONT] } };
    const lagged: Gear = { [CLOAK]: { capacity: 8, sockets: [E_GEN, E_CLASS, CLASS_FONT, E_CLASS] } };
    fakeBungie(real, { lagged });
    const inserts = insertSocketPlugFree.getMockImplementation()!;
    insertSocketPlugFree.mockImplementation(async (h: HttpClient, req: { plug: { socketIndex: number } }) => {
      if (req.plug.socketIndex === 3) throw new BungieHttpError(200, "DestinySocketActionNotAllowed", 1678);
      return inserts(h, req);
    });
    const pins = { [CLOAK]: { 1: CLASS_FONT, 2: CLASS_FONT, 3: POWERFUL_ATTRACTION } };
    const pieces = planPieces(clone(lagged));
    const armor = armorTargets(pieces, planLoadoutPlugs({ pieces, modHashes: [CLASS_FONT, CLASS_FONT, POWERFUL_ATTRACTION], plugInfo, placements: pins }));
    const run = applyPlugTargets({
      http,
      membershipType: 3,
      membershipId: "4611686018400000000",
      characterId: CHARACTER,
      targets: { items: armor, costs: plugCosts(pieces, armor, plugInfo) },
      equip: [],
    });
    await vi.runAllTimersAsync();
    const { outcomes } = await run;
    expect(insertSocketPlugFree.mock.calls.map((c) => c[1].plug.socketIndex)).toEqual([1, 3]);
    expect(outcomes.map((o) => [o.result.socketIndex, o.result.code, o.retried])).toEqual([
      [1, 1676, false],
      [3, 1678, false],
    ]);
  });
});

test.each([undefined, 800])("ordinary fashion retries a dropped insert with client shader %s", async current => {
  vi.useFakeTimers();
  try {
    const real = { [HELMET]: { capacity: 10, sockets: [700] } };
    fakeBungie(real, { drop: new Map([[`${HELMET}:0:900`, 1]]) });
    const pending = applyPlugTargets({ http, membershipType: 3, membershipId: "123", characterId: CHARACTER,
      equip: [], targets: { costs: {}, items: [{
        kind: "cosmetic", itemInstanceId: HELMET, sockets: [{ index: 0, plug: 900, current }],
      }] } });
    await vi.runAllTimersAsync();
    const { outcomes } = await pending;
    expect(outcomes[0]).toMatchObject({ retried: true, result: { ok: true } });
    expect(real[HELMET].sockets[0]).toBe(900);
  } finally {
    vi.useRealTimers();
  }
});
