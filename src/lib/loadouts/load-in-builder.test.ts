import { test, expect } from "vitest";
import { countMajorStatMods, isMajorStatMod } from "../dim/mod-hashes";
import { selectionsForLoadout } from "./load-in-builder";
import type { SavedLoadout } from "./types";
import type { PersistedSelections } from "../builder/selection-storage";

const existing: PersistedSelections = {
  version: 1,
  classType: 0,
  targets: [9, 9, 9, 9, 9, 9],
  major: 5,
  setReqs: { 1: 2 },
  raidReqs: {},
  setFilters: { minOwned: 0 },
  exoticName: "Old",
  exoticPerks: [1, 2],
  allowTuning: false,
  balancedTuning: false,
  legacyExotics: false,
  lowerTierArmor: true,
  legacyArmor: true,
  powerRange: {
    enabled: true,
    bounds: { min: 280, max: 290 },
    weapons: [null, 285, null],
    dreamersBond: false,
  },
  activeSubclass: "Arc",
  fragSel: { Arc: [5], Solar: [], Void: [], Stasis: [], Strand: [], Prismatic: [7] },
};

const saved = (over: Partial<SavedLoadout> = {}): SavedLoadout => ({
  id: "s",
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  loadout: {
    id: "x",
    name: "n",
    classType: 2,
    equipped: [],
    unequipped: [],
    parameters: {
      mods: [],
      assumeArmorMasterwork: 3,
      statConstraints: [{ statHash: 392767087, minStat: 100 }],
      setBonuses: { 42: 4 },
    },
  },
  ...over,
});

const statHashToIndex = { 392767087: 1 };

test("with a builder snapshot: restores it, keeps pins/filters, merges fragSel", () => {
  const out = selectionsForLoadout(
    saved({
      builder: {
        targets: [0, 100, 0, 0, 0, 0],
        major: 2,
        setReqs: { 42: 4 },
        raidReqs: { vow: 3 },
        exoticName: "Cenotaph Mask",
        exoticPerks: [null, null],
        allowTuning: true,
        balancedTuning: true,
        legacyExotics: true,
        lowerTierArmor: false,
        legacyArmor: false,
        powerRange: {
          enabled: true,
          bounds: { min: 287, max: 292 },
          weapons: [290, 291, 292],
          dreamersBond: true,
        },
        activeSubclass: "Prismatic",
        fragmentHashes: [8, 9],
      },
    }),
    existing,
    { pieces: [], statHashToIndex },
  );
  expect(out.classType).toBe(2);
  expect(out.major).toBe(2);
  expect(out.exoticName).toBe("Cenotaph Mask");
  expect(out.raidReqs).toEqual({ vow: 3 });
  expect(out.setFilters).toEqual(existing.setFilters);
  expect(out.activeSubclass).toBe("Prismatic");
  expect(out.fragSel.Prismatic).toEqual([8, 9]);
  expect(out.fragSel.Arc).toEqual([5]);
  expect(out.powerRange).toEqual({
    enabled: true,
    bounds: { min: 287, max: 292 },
    weapons: [290, 291, 292],
    dreamersBond: true,
  });
});

test("without a snapshot: derives targets/sets from parameters, exotic by name", () => {
  const out = selectionsForLoadout(saved(), null, {
    pieces: [],
    statHashToIndex,
    exoticName: "Cenotaph Mask",
  });
  expect(out.targets).toEqual([0, 100, 0, 0, 0, 0]);
  expect(out.setReqs).toEqual({ 42: 4 });
  expect(out.exoticName).toBe("Cenotaph Mask");
  expect(out.powerRange).toEqual({
    enabled: false,
    bounds: null,
    weapons: [null, null, null],
    dreamersBond: false,
  });
});

/** The loadout row an in-game import or an Equipped now save writes: totals, no targets. */
const fromInGame = (stats: number[]): SavedLoadout => {
  const s = saved({
    optimizer: {
      pieceIds: ["1", "2", "3", "4", "5"],
      baseStats: [0, 0, 0, 0, 0, 0],
      stats,
      tuningBonus: [0, 0, 0, 0, 0, 0],
      tuning: [null, null, null, null, null],
      modBonus: [0, 0, 0, 0, 0, 0],
      modsUsed: { major: 0, minor: 0 },
      artificeBonus: [0, 0, 0, 0, 0, 0],
      artifice: [null, null, null, null, null],
      total: stats.reduce((a, b) => a + b, 0),
      exotic: false,
      power: null,
    },
  });
  delete s.loadout.parameters.statConstraints;
  return s;
};

test("no snapshot and no stat constraints: targets are the loadout's own stats", () => {
  const stats = [31, 147, 62, 0, 200, 88];
  const s = fromInGame(stats);
  const out = selectionsForLoadout(s, existing, { pieces: [], statHashToIndex });
  expect(out.targets).toEqual(stats);
  // A copy: editing the targets must not edit the saved loadout's totals.
  expect(out.targets).not.toBe(s.optimizer!.stats);
});

test("own totals: the pool takes the loadout's lower-tier and legacy armor", () => {
  const tier3 = { isFestivalMask: false, archetype: "Brawler", isExotic: false };
  const legacy = { isFestivalMask: false, isExotic: false };
  const s = fromInGame([31, 147, 62, 0, 200, 88]);
  const out = selectionsForLoadout(s, existing, { pieces: [tier3, legacy], statHashToIndex });
  expect(out.lowerTierArmor).toBe(true);
  expect(out.legacyArmor).toBe(true);
  // Stat constraints are targets the user chose: the pool stays at its defaults.
  s.loadout.parameters.statConstraints = [{ statHash: 392767087, minStat: 100 }];
  const constrained = selectionsForLoadout(s, existing, { pieces: [tier3, legacy], statHashToIndex });
  expect(constrained.lowerTierArmor).toBe(false);
  expect(constrained.legacyArmor).toBe(false);
});

test("own totals: a loadout with no subclass counts no fragments", () => {
  const s = fromInGame([31, 147, 62, 0, 200, 88]);
  const out = selectionsForLoadout(s, existing, { pieces: [], statHashToIndex });
  // Totals were summed without fragments, so the kept subclass drops its picks.
  expect(out.activeSubclass).toBe("Arc");
  expect(out.fragSel.Arc).toEqual([]);
  expect(out.fragSel.Prismatic).toEqual([7]);
  const withSubclass = selectionsForLoadout(s, existing, {
    pieces: [],
    statHashToIndex,
    subclass: { subclass: "Void", fragmentHashes: [101] },
  });
  expect(withSubclass.fragSel.Void).toEqual([101]);
  expect(withSubclass.fragSel.Arc).toEqual([5]);
});

test("stat constraints win over the loadout's own stats", () => {
  const s = fromInGame([31, 147, 62, 0, 200, 88]);
  s.loadout.parameters.statConstraints = [{ statHash: 392767087, minStat: 100 }];
  const out = selectionsForLoadout(s, existing, { pieces: [], statHashToIndex });
  expect(out.targets).toEqual([0, 100, 0, 0, 0, 0]);
});

test("no snapshot, no stat constraints and no totals: no targets", () => {
  const s = saved();
  delete s.loadout.parameters.statConstraints;
  expect(selectionsForLoadout(s, existing, { pieces: [], statHashToIndex }).targets).toEqual([0, 0, 0, 0, 0, 0]);
});

test("any-class loadout keeps the current class", () => {
  const s = saved();
  s.loadout.classType = 3;
  expect(selectionsForLoadout(s, existing, { pieces: [], statHashToIndex }).classType).toBe(0);
});

test("imports restore the saved subclass and fragments instead of unrelated current selections", () => {
  const out = selectionsForLoadout(saved(), existing, {
    pieces: [],
    statHashToIndex, subclass: { subclass: "Void", fragmentHashes: [101, 102] },
  });
  expect(out.activeSubclass).toBe("Void");
  expect(out.fragSel.Void).toEqual([101, 102]);
  expect(out.fragSel.Arc).toEqual([5]);
});

test("opts.major overrides a stale builder snapshot (Optimize from edited mods)", () => {
  const out = selectionsForLoadout(
    saved({
      builder: {
        targets: [0, 100, 0, 0, 0, 0],
        major: 0,
        setReqs: {},
        raidReqs: {},
        exoticName: null,
        exoticPerks: [null, null],
        allowTuning: true,
        balancedTuning: true,
        legacyExotics: true,
        lowerTierArmor: false,
        legacyArmor: false,
        powerRange: { enabled: false, bounds: null, weapons: [null, null, null], dreamersBond: false },
        activeSubclass: "Prismatic",
        fragmentHashes: [],
      },
    }),
    existing,
    { pieces: [], statHashToIndex, major: 3 },
  );
  expect(out.major).toBe(3);
});

test("without a snapshot, opts.major is the selector value", () => {
  const out = selectionsForLoadout(saved(), null, { pieces: [], statHashToIndex, major: 2 });
  expect(out.major).toBe(2);
});

test("countMajorStatMods counts matching plugs and caps at 5", () => {
  const isMajor = (h: number) => h === 100 || h === 200 || h === 300;
  expect(countMajorStatMods([100, 50, 200, 100], isMajor)).toBe(3);
  expect(countMajorStatMods([100, 100, 100, 100, 200, 300], isMajor)).toBe(5);
  expect(countMajorStatMods([50, 51], isMajor)).toBe(0);
});

test("isMajorStatMod is a general-category +10 armor-stat plug", () => {
  const major = {
    plug: { plugCategoryIdentifier: "enhancements.v2_general" },
    investmentStats: [{ statTypeHash: 392767087, value: 10 }],
  };
  expect(isMajorStatMod(major)).toBe(true);
  expect(isMajorStatMod({ ...major, investmentStats: [{ statTypeHash: 392767087, value: 5 }] })).toBe(false);
  expect(isMajorStatMod(undefined)).toBe(false);
});
