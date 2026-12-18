import { planPiecesFromArmor } from "./plan-pieces";
import { test, expect, describe } from "vitest";
import { diffArmorSockets, planLoadoutPlugs as plan, planWithPriority, type PlanInput, type PlanPiece, type PlanSocket, type PlugInfo } from "./apply-plan";
import { clearsLeftover } from "./energy";

// Every plan below is also replayed against live energy the way Bungie applies it —
// one insert at a time — so an action order that overflows mid-apply fails the test
// even when the final state fits.
function planLoadoutPlugs(input: PlanInput) {
  const result = plan(input);
  for (const piece of input.pieces) {
    if (!piece.energy) continue;
    const socketed = new Map(piece.sockets.map((s) => [s.index, s.current]));
    let used = piece.energy.used;
    for (const a of result.plugs) {
      if (a.itemInstanceId !== piece.instanceId) continue;
      const cost = (h: number | undefined) => (h === undefined ? 0 : (INFO[h]?.cost ?? 0));
      used += cost(a.plugItemHash) - cost(socketed.get(a.socketIndex));
      socketed.set(a.socketIndex, a.plugItemHash);
      expect(used, `${a.label} overflows ${piece.name}`).toBeLessThanOrEqual(piece.energy.capacity);
    }
  }
  return result;
}

// Plug catalogue: 10x = major (+10, cost 3), 20x = minor (+5, cost 1), 300 = balanced,
// 31x = directional (+5 to stat x), 40x = artifice, 50x = fragments, 6xx = slot mods.
const INFO: Record<number, PlugInfo> = {
  101: { kind: "general", name: "Major A", cost: 3 },
  102: { kind: "general", name: "Major B", cost: 3 },
  201: { kind: "general", name: "Minor A", cost: 1 },
  300: { kind: "tuning", name: "Balanced Tuning", cost: 0 },
  311: { kind: "tuning", name: "Tune +1", cost: 0, tunedPlus: 1 },
  314: { kind: "tuning", name: "Tune +4", cost: 0, tunedPlus: 4 },
  401: { kind: "artifice", name: "Artifice +3", cost: 0 },
  501: { kind: "other", name: "Fragment One", cost: 0 },
  502: { kind: "other", name: "Fragment Two", cost: 0 },
  503: { kind: "other", name: "Fragment Three", cost: 0 },
  601: { kind: "other", name: "Helmet Mod", cost: 4 },
  602: { kind: "other", name: "Arms Mod", cost: 2 },
  999: { kind: "other", name: "Shader", cost: 0 },
};
const plugInfo = (h: number) => INFO[h];
const EMPTY_GENERAL = 9001;
const EMPTY_HELMET = 9002;

const general = (current = EMPTY_GENERAL): PlanSocket => ({ index: 1, kind: "general", current });
const tuning = (): PlanSocket => ({ index: 11, kind: "tuning" });
const helmetSlot = (current = EMPTY_HELMET): PlanSocket => ({
  index: 2,
  kind: "other",
  current,
  accepts: new Set([601, EMPTY_HELMET]),
});

const piece = (over: Partial<PlanPiece> & { instanceId: string }): PlanPiece => ({
  name: over.instanceId,
  sockets: [general(), tuning()],
  energy: { capacity: 10, used: 0 },
  ...over,
});

describe("general stat mods", () => {
  test("costliest first onto the piece with the most free energy; no-ops detected", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "full", energy: { capacity: 10, used: 9 } }),
        piece({ instanceId: "has-major", sockets: [general(101)], energy: { capacity: 10, used: 3 } }),
        piece({ instanceId: "empty" }),
      ],
      modHashes: [201, 101, 102],
      plugInfo,
    });
    expect(plan.inPlace.map((p) => p.label)).toEqual(["Major A → has-major"]);
    expect(plan.inPlace.map((p) => [p.plugItemHash, p.itemInstanceId])).toEqual([[101, "has-major"]]);
    expect(plan.plugs.map((p) => [p.plugItemHash, p.itemInstanceId, p.socketIndex])).toEqual([
      [201, "full", 1],
      [102, "empty", 1],
    ]);
    expect(plan.skipped).toEqual([]);
    expect(plan.placement).toEqual({
      full: { 1: 201, 11: undefined },
      "has-major": { 1: 101 },
      empty: { 1: 102, 11: undefined },
    });
  });

  test("replacing the current general mod frees its energy", () => {
    // 9 used of which 3 is the socketed major → replacing it with another major fits.
    const plan = planLoadoutPlugs({
      pieces: [piece({ instanceId: "p", sockets: [general(101)], energy: { capacity: 10, used: 9 } })],
      modHashes: [102],
      plugInfo,
    });
    expect(plan.plugs).toHaveLength(1);
    expect(plan.skipped).toEqual([]);
  });

  test("skips with a clear reason when nothing fits or no socket exists", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "tight", energy: { capacity: 10, used: 8 } }),
        piece({ instanceId: "no-socket", sockets: [] }),
      ],
      modHashes: [101, 102, 7],
      plugInfo,
    });
    expect(plan.plugs).toEqual([]);
    expect(plan.skipped).toEqual([
      "Unknown mod #7",
      "Major A: no free mod socket with enough energy — remove other mods first",
      "Major B: no free mod socket with enough energy — remove other mods first",
    ]);
  });
});

describe("mods the loadout doesn't list", () => {
  const clearable = (index: number, current: number): PlanSocket => ({ index, kind: "general", current, empty: EMPTY_GENERAL });

  test("an automatic mod replaces a departing mod in one write on interchangeable sockets", () => {
    const accepts = new Set([601, 602, EMPTY_HELMET]);
    const slots = [
      { ...helmetSlot(), index: 1, empty: EMPTY_HELMET, plugSetHash: 7, accepts },
      { ...helmetSlot(601), index: 2, empty: EMPTY_HELMET, plugSetHash: 7, accepts: new Set(accepts) },
    ];
    const apply = (sockets: PlanSocket[], placements?: PlanInput["placements"]) => planLoadoutPlugs({
      pieces: [piece({ instanceId: "p", sockets, energy: { used: 4, capacity: 4 } })],
      modHashes: [602], plugInfo, placements,
    });
    const result = apply(slots);
    expect(result.plugs.map(p => [p.socketIndex, p.plugItemHash])).toEqual([[2, 602]]);
    expect(result.assigned.p).toEqual({ 2: 602 });
    expect(apply(slots, { p: { 1: 602 } }).assigned.p).toEqual({ 1: 602 });
    const adjacent = [{ ...slots[0], disabled: true }, { ...slots[1], current: 602 }];
    expect(apply(adjacent, { p: { 1: 602 } }).assigned.p).toEqual({ 1: 602 });
    expect(apply([slots[0], { ...slots[1], disabled: true }]).assigned.p).toEqual({ 1: 602 });
    expect(apply([{ ...slots[0], disabled: true }, slots[1]]).assigned.p).toEqual({ 2: 602 });
    expect(apply([slots[0], { ...slots[1], disabled: true, current: 602 }]).plugs).toEqual([]);
    expect(apply([slots[0], { ...slots[1], plugSetHash: 8 }]).assigned.p).toEqual({ 1: 602 });
  });

  test("are cleared first, freeing the energy the loadout's mods need", () => {
    // Two leftover majors (6 of 10 used) leave no room for the loadout's two majors.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "p",
          sockets: [clearable(1, 101), clearable(2, 101), clearable(3, EMPTY_GENERAL)],
          energy: { capacity: 10, used: 6 },
        }),
      ],
      modHashes: [102, 201],
      plugInfo,
    });
    expect(plan.skipped).toEqual([]);
    // The loadout's mods simply replace the leftovers.
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [1, 102],
      [2, 201],
    ]);
    expect(plan.placement.p).toEqual({ 1: 102, 2: 201 });
  });

  test("a refill that frees energy runs before an insert that needs it", () => {
    // 3 of 5 used by a leftover major in socket 2. Placing costliest first puts the new
    // major into empty socket 1 and the minor over the leftover — only legal in that
    // final state if the minor goes in first.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "p",
          sockets: [clearable(1, EMPTY_GENERAL), clearable(2, 101)],
          energy: { capacity: 5, used: 3 },
        }),
      ],
      modHashes: [102, 201],
      plugInfo,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [2, 201],
      [1, 102],
    ]);
  });

  test("clears run before inserts so a replacement never needs the leftover's energy", () => {
    // 8 of 10 used: 7 by leftovers in sockets 1–3, 1 by the piece itself. The loadout
    // wants a major in socket 3.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "p",
          sockets: [clearable(1, 101), clearable(2, 101), clearable(3, 201)],
          energy: { capacity: 10, used: 8 },
        }),
      ],
      modHashes: [102],
      plugInfo,
      placements: { p: { 3: 102 } },
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash, p.label])).toEqual([
      [1, EMPTY_GENERAL, "Remove Major A → p"],
      [2, EMPTY_GENERAL, "Remove Major A → p"],
      [3, 102, "Major B → p"],
    ]);
  });

  test("a loadout mod already in place stays; an unclearable socket is left alone", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "p",
          sockets: [clearable(1, 101), clearable(2, 201), { index: 3, kind: "general", current: 102 }],
          energy: { capacity: 10, used: 7 },
        }),
      ],
      modHashes: [101],
      plugInfo,
    });
    expect(plan.inPlace.map((p) => p.socketIndex)).toEqual([1]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([[2, EMPTY_GENERAL]]);
    expect(plan.placement.p).toEqual({ 1: 101, 3: 102 });
    expect(plan.assigned).toEqual({ p: { 1: 101 } });
  });

  test("a mod already in place is only kept while a pinned placement leaves room for it", () => {
    // Two 4-cost helmet mods socketed (8 of 10); the loadout pins a 3-cost major into the
    // empty general socket and lists both helmet mods — only one of them still fits.
    const slot = (index: number): PlanSocket => ({ ...helmetSlot(601), index, empty: EMPTY_HELMET });
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "helmet",
          sockets: [clearable(1, EMPTY_GENERAL), slot(2), slot(3)],
          energy: { capacity: 10, used: 8 },
        }),
      ],
      modHashes: [601, 601, 101],
      plugInfo,
      placements: { helmet: { 1: 101 } },
    });
    expect(plan.skipped).toEqual(["Helmet Mod: no socket on this armor takes it (or not enough energy)"]);
    expect(plan.inPlace.map((p) => p.socketIndex)).toEqual([2]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [3, EMPTY_HELMET],
      [1, 101],
    ]);
  });

  test("0-cost tuning and artifice plugs stay — they carry stats, not energy", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({
          instanceId: "p",
          sockets: [
            clearable(1, 101),
            { index: 11, kind: "tuning", current: 311, empty: 300 },
            { index: 12, kind: "artifice", current: 401, empty: 400 },
          ],
          energy: { capacity: 10, used: 3 },
        }),
      ],
      modHashes: [],
      plugInfo,
    });
    expect(plan.plugs.map((p) => p.label)).toEqual(["Remove Major A → p"]);
    expect(plan.placement.p).toEqual({ 11: 311, 12: 401 });
  });

  test("a partial apply clears leftovers just the same — the editor's rule, no exceptions", () => {
    // The shader can't go anywhere, but that doesn't change what happens to the rest:
    // exactly the sockets `clearsLeftover` flags (what the mod editor labels) are cleared.
    const sockets = [clearable(1, 101), clearable(2, EMPTY_GENERAL), { index: 11, kind: "tuning" as const, current: 311, empty: 300 }];
    const plan = planLoadoutPlugs({
      pieces: [piece({ instanceId: "p", sockets, energy: { capacity: 10, used: 3 } })],
      modHashes: [201, 999],
      plugInfo,
      placements: { p: { 2: 201 } },
    });
    expect(plan.skipped).toEqual(["Shader: no socket on this armor takes it (or not enough energy)"]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [1, EMPTY_GENERAL],
      [2, 201],
    ]);
    const cost = (h: number) => INFO[h]?.cost ?? 0;
    const flagged = sockets.filter((s) => s.index !== 2 && clearsLeftover(s.current, s.empty, cost)).map((s) => s.index);
    expect(plan.plugs.filter((a) => a.label.startsWith("Remove ")).map((a) => a.socketIndex)).toEqual(flagged);
  });

  test("a leftover slot mod is cleared too", () => {
    const plan = planLoadoutPlugs({
      pieces: [piece({ instanceId: "helmet", sockets: [{ ...helmetSlot(601), empty: EMPTY_HELMET }] })],
      modHashes: [],
      plugInfo,
    });
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash, p.label])).toEqual([
      [2, EMPTY_HELMET, "Remove Helmet Mod → helmet"],
    ]);
  });
});

describe("slot-specific mods + placements", () => {
  test("a slot mod only goes where its plug set accepts it, and shares energy with the stat mod", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "helmet", sockets: [general(), helmetSlot()] }),
        piece({ instanceId: "arms", sockets: [general(), { index: 2, kind: "other", accepts: new Set([602]) }] }),
      ],
      modHashes: [601, 101, 102],
      plugInfo,
    });
    const at = (id: string, idx: number) => plan.plugs.find((p) => p.itemInstanceId === id && p.socketIndex === idx)?.plugItemHash;
    expect(at("helmet", 2)).toBe(601); // helmet mod (cost 4)
    // Majors (3 each): helmet has 6 free after the helmet mod → one fits; arms takes the other.
    expect([at("helmet", 1), at("arms", 1)].sort()).toEqual([101, 102]);
    expect(plan.skipped).toEqual([]);
  });

  test("energy overflow on one piece skips the mod that doesn't fit", () => {
    const plan = planLoadoutPlugs({
      pieces: [piece({ instanceId: "helmet", sockets: [general(), helmetSlot()], energy: { capacity: 6, used: 0 } })],
      modHashes: [601, 101],
      plugInfo,
    });
    expect(plan.plugs.map((p) => p.plugItemHash)).toEqual([601]);
    expect(plan.skipped).toEqual([
      "Major A: no free mod socket with enough energy — remove other mods first",
    ]);
  });

  test("explicit placements win over auto-placement", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "a", energy: { capacity: 10, used: 5 } }),
        piece({ instanceId: "b" }), // more free energy — auto would pick this
      ],
      modHashes: [101],
      plugInfo,
      placements: { a: { 1: 101 } },
    });
    expect(plan.plugs.map((p) => p.itemInstanceId)).toEqual(["a"]);
  });

  test("a placement that no longer fits falls back to auto-placement", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "a", energy: { capacity: 10, used: 9 } }),
        piece({ instanceId: "b" }),
      ],
      modHashes: [101],
      plugInfo,
      placements: { a: { 1: 101 }, gone: { 1: 101 } },
    });
    expect(plan.plugs.map((p) => p.itemInstanceId)).toEqual(["b"]);
  });
});

describe("tuning + artifice", () => {
  test("directional goes to the matching tuned stat, exotics are flexible, balanced fills the rest", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "t1", tunedStat: 1 }),
        piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true }),
        piece({ instanceId: "t4", tunedStat: 4 }),
        piece({ instanceId: "art", sockets: [general(), { index: 12, kind: "artifice" }] }),
      ],
      modHashes: [300, 314, 311, 300, 401, 401],
      plugInfo,
    });
    const byHash = (h: number) => plan.plugs.filter((p) => p.plugItemHash === h).map((p) => p.itemInstanceId);
    expect(byHash(314)).toEqual(["t4"]);
    expect(byHash(311)).toEqual(["t1"]);
    expect(byHash(300)).toEqual(["exo"]);
    expect(byHash(401)).toEqual(["art"]);
    // Tuning is seated before the other mods, so its leftover is reported first.
    expect(plan.skipped).toEqual([
      "Balanced Tuning: no tunable piece left",
      "Artifice +3: no artifice piece left",
    ]);
    // …and the same mods by hash, so an editor rebuilding the mod list can keep them.
    expect(plan.unplaced).toEqual([
      { hash: 300, reason: "no tunable piece left" },
      { hash: 401, reason: "no artifice piece left" },
    ]);
  });

  // The seat each tuning mod ends in, by piece — whether it was plugged or already there.
  const tuningSeats = (result: ReturnType<typeof plan>) =>
    Object.fromEntries(Object.entries(result.placement).map(([id, row]) => [id, row[11]]));
  const tunedSocket = (current?: number): PlanSocket[] => [general(), { index: 11, kind: "tuning", current }];

  test("an exotic already holding a directional gives it up when a fixed roll needs it", () => {
    // Three +4s and two +1s over an exotic, three pieces rolled +4 and one rolled +1. The
    // exotic has a +4 on from an earlier build: keeping it there would leave one +4 piece
    // empty and the second +1 with nowhere to go.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true, sockets: tunedSocket(314) }),
        piece({ instanceId: "arms", tunedStat: 4 }),
        piece({ instanceId: "chest", tunedStat: 4 }),
        piece({ instanceId: "legs", tunedStat: 4 }),
        piece({ instanceId: "bond", tunedStat: 1 }),
      ],
      modHashes: [311, 314, 314, 314, 311],
      plugInfo,
    });
    expect(plan.skipped).toEqual([]);
    expect(tuningSeats(plan)).toEqual({ exo: 311, arms: 314, chest: 314, legs: 314, bond: 311 });
  });

  test("a piece holding Balanced gives it up for the directional only it can take", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "t1", tunedStat: 1, sockets: tunedSocket(300) }),
        piece({ instanceId: "t4", tunedStat: 4 }),
      ],
      modHashes: [300, 311],
      plugInfo,
    });
    expect(plan.skipped).toEqual([]);
    expect(tuningSeats(plan)).toEqual({ t1: 311, t4: 300 });
  });

  test("tuning already where it belongs is left alone", () => {
    // One more +4 than there are +4 pieces: the copy the exotic already holds stays on it.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true, sockets: tunedSocket(314) }),
        piece({ instanceId: "legs", tunedStat: 4, sockets: tunedSocket(314) }),
        piece({ instanceId: "bond", tunedStat: 1, sockets: tunedSocket(300) }),
      ],
      modHashes: [314, 300, 314],
      plugInfo,
    });
    expect(plan.plugs).toEqual([]);
    expect(plan.inPlace.map((p) => [p.plugItemHash, p.itemInstanceId])).toEqual([
      [314, "exo"],
      [314, "legs"],
      [300, "bond"],
    ]);
  });

  test("armor that already matches the loadout is not reshuffled", () => {
    // The exotic holds the directional and the piece rolled for it holds Balanced. Balanced
    // gives different stats on different pieces, so swapping the two would change the build.
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true, sockets: tunedSocket(314) }),
        piece({ instanceId: "legs", tunedStat: 4, sockets: tunedSocket(300) }),
      ],
      modHashes: [314, 300],
      plugInfo,
    });
    expect(plan.plugs).toEqual([]);
    expect(tuningSeats(plan)).toEqual({ exo: 314, legs: 300 });
  });

  test("a tuning the user pinned in the mod picker is kept", () => {
    const plan = planLoadoutPlugs({
      pieces: [
        piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true }),
        piece({ instanceId: "legs", tunedStat: 4 }),
      ],
      modHashes: [314, 300],
      plugInfo,
      placements: { exo: { 11: 314 } },
    });
    expect(tuningSeats(plan)).toEqual({ exo: 314, legs: 300 });
  });

  test("a directional with no matching piece falls back to a flexible exotic", () => {
    const plan = planLoadoutPlugs({
      pieces: [piece({ instanceId: "exo", tunedStat: 0, flexibleTuning: true })],
      modHashes: [314],
      plugInfo,
    });
    expect(plan.plugs[0].itemInstanceId).toBe("exo");
  });
});

describe("fragments", () => {
  test("swaps the super when the loadout specifies a different one", () => {
    const plan = planLoadoutPlugs({
      pieces: [], modHashes: [], plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [
          { kind: "super", start: 0, count: 1, current: { 0: 801 }, desired: [802] },
        ],
      },
    });
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([[0, 802]]);
    expect(plan.inPlace.map((p) => p.label)).toEqual([]);
  });

  test("pins an ability, leaving one already socketed alone", () => {
    const plan = planLoadoutPlugs({
      pieces: [], modHashes: [], plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [
          { kind: "ability", start: 4, count: 1, current: { 0: 801, 4: 901 }, desired: [902] },
          { kind: "ability", start: 3, count: 1, current: { 0: 801, 3: 911 }, desired: [911] },
        ],
      },
    });
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash, p.label])).toEqual([[4, 902, "Ability #902 → subclass"]]);
    expect(plan.inPlace.map((p) => p.label)).toEqual(["Ability #911 → subclass"]);
    expect(plan.inPlace.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([[3, 911]]);
  });

  test("applies aspects before fragments, retains swaps, and clears removed selections", () => {
    const plan = planLoadoutPlugs({
      pieces: [], modHashes: [], plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [
          { kind: "aspect", start: 7, count: 2, current: { 7: 701, 8: 702 }, desired: [703, 701], emptyHash: 700, clearUnused: true },
          { kind: "fragment", start: 9, count: 6, current: { 9: 501, 10: 502, 11: 503 }, desired: [504, 501], emptyHash: 500, clearUnused: true },
        ],
      },
    });
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [8, 703], [10, 504], [11, 500],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  test("explicit empty selections clear known sockets without touching locked ones", () => {
    const plan = planLoadoutPlugs({
      pieces: [], modHashes: [], plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [{ kind: "fragment", start: 7, count: 6, current: { 7: 501, 8: 500 }, desired: [], emptyHash: 500, clearUnused: true }],
      },
    });
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([[7, 500]]);
  });

  test("keeps present fragments, replaces unwanted ones lowest-index first", () => {
    const plan = planLoadoutPlugs({
      pieces: [],
      modHashes: [],
      plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [{ kind: "fragment", start: 7, count: 4, current: { 7: 999, 8: 501, 9: 0 }, desired: [501, 502, 503] }],
      },
    });
    expect(plan.inPlace.map((p) => p.label)).toEqual(["Fragment One → subclass"]);
    expect(plan.inPlace.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([[8, 501]]);
    expect(plan.plugs.map((p) => [p.socketIndex, p.plugItemHash])).toEqual([
      [7, 502],
      [9, 503],
    ]);
  });

  test("reports fragments that don't fit", () => {
    const plan = planLoadoutPlugs({
      pieces: [],
      modHashes: [],
      plugInfo,
      subclass: {
        instanceId: "sub",
        groups: [{ kind: "fragment", start: 7, count: 1, current: {}, desired: [501, 502] }],
      },
    });
    expect(plan.plugs).toHaveLength(1);
    expect(plan.skipped).toEqual(["Fragment Two: no fragment socket left"]);
  });
});

test("a mod no socket accepts is reported, not applied", () => {
  const plan = planLoadoutPlugs({
    pieces: [piece({ instanceId: "p", sockets: [general(), helmetSlot()] })],
    modHashes: [999],
    plugInfo,
  });
  expect(plan.plugs).toEqual([]);
  expect(plan.skipped).toEqual(["Shader: no socket on this armor takes it (or not enough energy)"]);
  expect(plan.unplaced).toEqual([{ hash: 999, reason: "no socket on this armor takes it (or not enough energy)" }]);
});

test("an unknown mod hash is reported and kept as unplaced", () => {
  const plan = planLoadoutPlugs({ pieces: [piece({ instanceId: "p" })], modHashes: [7777, 201], plugInfo });
  expect(plan.skipped).toEqual(["Unknown mod #7777"]);
  expect(plan.unplaced).toEqual([{ hash: 7777, reason: "unknown mod" }]);
  expect(plan.plugs.map((p) => p.plugItemHash)).toEqual([201]);
});

test("a fully placed loadout has nothing unplaced", () => {
  const plan = planLoadoutPlugs({ pieces: [piece({ instanceId: "p" })], modHashes: [101], plugInfo });
  expect(plan.unplaced).toEqual([]);
});

describe("planWithPriority", () => {
  // One piece with room for 6: a major (3) and the helmet mod (4) don't both fit.
  const input = (): PlanInput => ({
    pieces: [piece({ instanceId: "p", sockets: [general(), helmetSlot()], energy: { capacity: 6, used: 0 } })],
    modHashes: [101, 601],
    plugInfo,
  });

  test("without priority, the pickier, costlier slot mod takes the energy", () => {
    const result = planLoadoutPlugs(input());
    expect(result.assigned).toEqual({ p: { 2: 601 } });
    expect(result.unplaced.map((u) => u.hash)).toEqual([101]);
  });

  test("the priority mods are seated first and the rest share what's left", () => {
    const result = planWithPriority(input(), [101]);
    expect(result.assigned).toEqual({ p: { 1: 101 } });
    expect(result.unplaced.map((u) => u.hash)).toEqual([601]);
  });

  test("a pinned socket on the same piece doesn't unseat the priority mods", () => {
    const pinned: PlanInput = {
      pieces: [
        piece({
          instanceId: "p",
          tunedStat: 4,
          sockets: [general(), helmetSlot(), { index: 11, kind: "tuning" }],
          energy: { capacity: 6, used: 0 },
        }),
      ],
      modHashes: [101, 601, 314],
      plugInfo,
      placements: { p: { 11: 314 } },
    };
    const result = planWithPriority(pinned, [101, 314]);
    expect(result.assigned).toEqual({ p: { 1: 101, 11: 314 } });
    expect(result.unplaced.map((u) => u.hash)).toEqual([601]);
  });
});

test("roll and kind allow tuning and artifice even when plug sets are trimmed", () => {
  const pieces = planPiecesFromArmor([{
    instanceId: "p", name: "Helmet", tunedStat: 1,
    armorSockets: [
      { index: 4, kind: "tuning", plugHash: 300, plugSetHash: 700 },
      { index: 5, kind: "artifice", plugHash: 9010, plugSetHash: 701 },
    ],
  } as never], { def: () => undefined } as never);
  expect(plan({ pieces, modHashes: [311, 401], plugInfo }).assigned).toEqual({ p: { 4: 311, 5: 401 } });
});

test("failed reseating retains the greedy result and every pin", () => {
  const pieces: PlanPiece[] = [{ instanceId: "p", name: "Helmet", energy: { used: 0, capacity: 6 }, sockets: [
    { index: 0, kind: "general", current: EMPTY_GENERAL, empty: EMPTY_GENERAL },
    { index: 1, kind: "other", current: EMPTY_HELMET, empty: EMPTY_HELMET, accepts: new Set([601]) },
  ] }];
  const result = plan({ pieces, modHashes: [101, 601], placements: { p: { 0: 101 } }, plugInfo });
  expect(result.assigned).toEqual({ p: { 0: 101 } });
  expect(result.unplaced.map(m => m.hash)).toEqual([601]);
});

test("armor writes respect energy and copy limits across all three-socket transitions", () => {
  // Hashes 1–3 cost their hash, 0 is empty. Include permutations where
  // only one participating socket has a known empty plug.
  const states = Array.from({ length: 64 }, (_, n) => [n % 4, (n >> 2) % 4, n >> 4]);
  const count = (s: number[], h: number) => s.filter(x => x === h).length;
  const used = (s: number[]) => s.reduce((n, h) => n + h, 0);
  let cases = 0;
  for (const from of states) for (const to of states) {
    const permutation = !from.includes(0) && new Set(from).size === 3 && from.every(h => to.includes(h));
    const moving = from.map((_, i) => i).filter(i => from[i] !== to[i]);
    for (const only of permutation ? [undefined, ...moving] : [undefined]) {
      const sockets = from.map((current, index) => ({
        index, current, desired: to[index], assigned: !!to[index], empty: only === undefined || only === index ? 0 : undefined,
      }));
      const { freeing, using } = diffArmorSockets(sockets, h => h ?? 0);
      const live = [...from];
      for (const step of [...freeing, ...using]) {
        expect(step.current).toBe(from[step.index]);
        live[step.index] = step.desired;
        expect(used(live)).toBeLessThanOrEqual(Math.max(used(from), used(to)));
        const h = step.desired;
        if (h) expect(count(live, h)).toBeLessThanOrEqual(Math.max(count(from, h), count(to, h)));
      }
      expect(live).toEqual(to);
      cases++;
    }
  }
  expect(cases).toBe(4168);
});
