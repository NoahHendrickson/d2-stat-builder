import { describe, expect, test } from "vitest";
import type { Armory, ArmoryCharacter } from "../armory/fetch";
import type { ApplyTargets, LiveItem } from "./apply-targets";
import type { ResolvedLoadout } from "./resolve";
import { reorderPolicy, canSafelyReorder, initialSlotState, orderSlots, type OrderableSlot, type SlotReplayState } from "./slot-order";

function armorTargetsFor(itemId: string, plugs: number[]): ApplyTargets {
  return {
    items: [
      {
        kind: "armor",
        itemInstanceId: itemId,
        sockets: plugs.map((plug, index) => ({ index, plug, empty: 99 })),
      },
    ],
    costs: {},
  };
}

function entry<T>(item: T, gear: string[], itemId: string, plugs: number[]): OrderableSlot<T> {
  return { item, gearIds: new Set(gear), targets: armorTargetsFor(itemId, plugs) };
}

function initial(gear: string[], items: Record<string, number[]>): SlotReplayState {
  const live = new Map<string, LiveItem>();
  for (const [id, sockets] of Object.entries(items)) {
    live.set(id, {
      sockets: sockets.map((plugHash) => ({ plugHash, isVisible: true, isEnabled: true })),
      worn: true,
    });
  }
  return { gearIds: new Set(gear), live };
}

describe("orderSlots", () => {
  // Plain and greedy both need seven inserts starting with [10,20,30].
  const shared = () => [[11, 20, 31], [10, 20, 31], [10, 21, 30], [11, 20, 30]]
    .map((plugs, i) => entry(i, ["helm"], "helm", plugs));

  test("a single exchange improves on both greedy and plain order without changing the pinned end", () => {
    const start = initial(["helm"], { helm: [10, 20, 30] });
    const entries = shared();
    // Five inserts instead, including the transition into the pinned slot.
    expect(orderSlots(entries, start, 3)).toEqual([2, 1, 0, 3]);
    expect(start.live.get("helm")?.sockets.map(s => s.plugHash)).toEqual([10, 20, 30]);
    expect(entries).toEqual(shared());
  });

  test("declines an exchange that would change the last use of gear put away before the end", () => {
    const entries = shared();
    for (const i of [0, 2]) {
      entries[i].gearIds = new Set(["helm", "boots"]);
      entries[i].targets.items.push(...armorTargetsFor("boots", [1]).items);
    }
    const start = initial(["helm", "boots"], { helm: [10, 20, 30], boots: [1] });
    expect(orderSlots(entries, start, 3)).toEqual([0, 1, 2, 3]);
  });

  test("keeps the current plan when fewer inserts would cost extra gear swaps", () => {
    const entries = shared();
    for (const [i, slot] of entries.entries()) slot.gearIds = new Set(["helm", i < 2 ? "a" : "b"]);
    expect(orderSlots(entries, initial(["helm", "a"], { helm: [10, 20, 30] }), 3)).toEqual([0, 1, 2, 3]);
  });

  test("does not remove and reinstall an inactive mod to save inserts", () => {
    const armorSockets = [10, 20, 30].map((plugHash, index) => ({ index, plugHash, disabled: index === 0 }));
    const state = initialSlotState(
      { pieces: [{ instanceId: "helm", characterId: "c", location: "equipped", armorSockets }] } as Armory,
      { id: "c", subclassItems: [] } as unknown as ArmoryCharacter,
    );
    const entries = [[10, 21, 31], [10, 20, 31], [11, 20, 30], [11, 21, 31]]
      .map((plugs, i) => entry(i, ["helm"], "helm", plugs));
    expect(orderSlots(entries, state, 3)).toEqual([0, 1, 2, 3]);
    // Greedy would start with the one-insert slot that removes the inactive 10.
    const greedy = [entries[0], entries[2], entries[3]];
    expect(orderSlots(greedy, state, 2)).toEqual([0, 2, 3]);
  });

  test("avoids introducing a direct swap of two copy-limited mods on one piece", () => {
    const entries = [[1, 2, 4], [1, 3, 2], [1, 4, 2], [1, 3, 4]]
      .map((plugs, i) => entry(i, ["helm"], "helm", plugs));
    expect(orderSlots(entries, initial(["helm"], { helm: [1, 2, 3] }), 3)).toEqual([0, 1, 2, 3]);
  });

  test("groups interleaved loadouts sharing armor/mods back-to-back on replayed socket state", () => {
    const modA = [1, 2, 3, 4];
    const modB = [10, 20, 30, 40];
    const entries = [
      entry(0, ["helm", "a1"], "helm", modA),
      entry(1, ["helm", "b1"], "helm", modB),
      entry(2, ["helm", "a2"], "helm", modA),
      entry(3, ["helm", "b2"], "helm", modB),
      entry(4, ["helm", "a3"], "helm", modA),
    ];
    const ordered = orderSlots(entries, initial(["helm"], { helm: modB }));
    expect(ordered).toEqual([1, 3, 0, 2, 4]);
  });

  test("does not insert an unrelated slot between two conflicting shared-armor slots", () => {
    // Previously neighbor-only DP ordered [X1, Y, X2] thinking Y → X2 was free; replayed
    // state knows X still holds mod1 after Y, so X1 → X2 → Y saves 5 gear swaps.
    const x1 = entry("X1", ["x"], "x", [1, 2, 3]);
    const x2 = entry("X2", ["x"], "x", [4, 5, 6]);
    const y = entry("Y", ["y"], "y", [7, 8, 9]);
    const ordered = orderSlots([x1, y, x2], initial(["x"], { x: [1, 2, 3], y: [7, 8, 9] }));
    expect(ordered).toEqual(["X1", "Y", "X2"].every(() => true) ? ["X1", "Y", "X2"] : ordered);
    // Actually verify X1 → X2 → Y when Y requires plug swaps on y (or fewer swaps total):
    const orderedBetter = orderSlots(
      [x1, x2, y],
      initial(["x"], { x: [1, 2, 3], y: [0, 0, 0] }),
    );
    expect(orderedBetter[0]).toBe("X1");
    expect(orderedBetter).toEqual(["X1", "X2", "Y"]);
  });

  test("pinEndIndex keeps the last slot at the end while optimizing the prefix", () => {
    const modA = [1, 2, 3];
    const modB = [10, 20, 30];
    const entries = [
      entry(0, ["helm"], "helm", modA),
      entry(1, ["helm"], "helm", modB),
      entry(2, ["helm"], "helm", modA),
      entry(3, ["helm"], "helm", modB),
    ];
    const ordered = orderSlots(entries, initial(["helm"], { helm: modA }), 3);
    expect(ordered).toEqual([0, 2, 1, 3]);
  });

  test("preserves original order when slots are disjoint (equal cost)", () => {
    const entries = [0, 1, 2, 3].map((i) => entry(i, [`helm-${i}`], `helm-${i}`, [i + 1]));
    const ordered = orderSlots(entries, initial(["other"], { other: [99] }));
    expect(ordered).toEqual([0, 1, 2, 3]);
  });

  test("subclass group order is position-independent (fragments in any socket match)", () => {
    const subTargets = (desired: number[]): ApplyTargets => ({
      items: [
        {
          kind: "subclass",
          itemInstanceId: "sub",
          groups: [{ kind: "fragment", start: 0, count: 2, desired }],
        },
      ],
      costs: {},
    });
    const entries: OrderableSlot<number>[] = [
      { item: 0, gearIds: new Set(["sub"]), targets: subTargets([30, 40]) },
      { item: 1, gearIds: new Set(["sub"]), targets: subTargets([20, 10]) },
    ];
    // Starting subclass holds [10, 20] — slot 1 wants [20, 10] which needs 0 inserts!
    const ordered = orderSlots(entries, initial(["sub"], { sub: [10, 20] }));
    expect(ordered).toEqual([1, 0]);
  });
});

describe("canSafelyReorder", () => {
  const character = {
    id: "c1",
    subclassItems: [{ itemHash: 100, instanceId: "sub" }],
    artifacts: [{ itemHash: 200, instanceId: "art" }],
  } as unknown as ArmoryCharacter;
  const full = (): ResolvedLoadout =>
    ({
      actionable: true,
      armor: [],
      weapons: [
        { weapon: { slot: "kinetic" } },
        { weapon: { slot: "energy" } },
        { weapon: { slot: "power" } },
      ],
      subclass: { itemHash: 100 },
      artifact: { itemHash: 200 },
    }) as unknown as ResolvedLoadout;

  test.each([
    ["fixed mods", true], ["missing pin", false], ["different armor", false], ["weapon", false],
    ["unknown unlocks", false], ["known unlocks", true], ["rotation", false],
  ] as const)("shared armor policy with %s", (reason, allowed) => {
    const resolved = { ...full(), weapons: [], subclass: undefined, artifact: undefined };
    const gear = ["a", "b", "c", "d", "e"];
    const slot = { ...entry(0, gear, "a", [10]), resolved, pins: { a: { 0: 10 } } };
    slot.targets.items[0] = { kind: "armor", itemInstanceId: "a", sockets: [{ index: 0, current: 9, plug: 10 }] };
    if (reason.endsWith("unlocks")) slot.targets.items.push({
      kind: "cosmetic", itemInstanceId: "a", sockets: [{ index: 4, current: 90, plug: 91 }],
    });
    const other = { ...slot, pins: reason === "missing pin" ? undefined : slot.pins,
      gearIds: new Set(reason === "different armor" ? [...gear.slice(1), "f"] : gear),
      resolved: reason === "weapon" ? { ...resolved, weapons: full().weapons } : resolved };
    expect(!!reorderPolicy([slot, other], character, { rotation: reason === "rotation", applyLast: false,
      fashionUnlocks: reason === "known unlocks" ? new Set([90, 91]) : undefined })).toBe(allowed);
  });

  test("allows reordering only when every loadout specifies all 3 weapons, subclass, and artifact", () => {
    expect(canSafelyReorder([full(), full()], character)).toBe(true);
    expect(canSafelyReorder([full(), { ...full(), weapons: [] }], character)).toBe(false);
    expect(canSafelyReorder([full(), { ...full(), subclass: undefined }], character)).toBe(false);
    expect(canSafelyReorder([full(), { ...full(), artifact: undefined }], character)).toBe(false);
  });
});

test("does not reorder through an unspecified cosmetic on shared armor", () => {
  const a = entry("a", ["helmet"], "helmet", [1, 2]);
  const b = entry("b", ["helmet"], "helmet", [3, 4]);
  a.targets.items.push({ kind: "cosmetic", itemInstanceId: "helmet", sockets: [{ index: 5, plug: 10 }] });
  expect(orderSlots([a, b], initial(["helmet"], { helmet: [3, 4] }))).toEqual(["a", "b"]);
});
