import { describe, expect, it } from "vitest";
import {
  clearClassBound,
  DEFAULT_TAB,
  setTabField,
  tabFromSnapshot,
  theorySnapshot,
  theoryToBuilds,
  updateTabs,
  type BuilderTabs,
  type TabSelections,
} from "./use-builder-tabs";

const picked: TabSelections = {
  ...DEFAULT_TAB,
  targets: [100, 0, 0, 0, 0, 0],
  setReqs: { 1: 2 },
  raidReqs: { dsc: 2 },
  exoticName: "Foo",
  exoticPerks: [1, 2],
};

const state = (actual: TabSelections, theoretical: TabSelections): BuilderTabs => ({
  mode: "actual",
  actual,
  theoretical,
});

describe("updateTabs", () => {
  it("writes to the named tab and leaves the other alone", () => {
    const before = state(DEFAULT_TAB, DEFAULT_TAB);
    const after = updateTabs(before, "actual", (t) => setTabField(t, "major", 3));
    expect(after.actual.major).toBe(3);
    expect(after.theoretical).toBe(DEFAULT_TAB);
  });

  it("applies a functional update to each tab's own value with 'both'", () => {
    const before = state({ ...DEFAULT_TAB, major: 1 }, { ...DEFAULT_TAB, major: 4 });
    const after = updateTabs(before, "both", (t) => setTabField(t, "major", (m) => m + 1));
    expect(after.actual.major).toBe(2);
    expect(after.theoretical.major).toBe(5);
  });

  it("keeps the state object when nothing changed", () => {
    const before = state(picked, DEFAULT_TAB);
    expect(updateTabs(before, "actual", (t) => setTabField(t, "major", 0))).toBe(before);
    expect(updateTabs(before, "both", (t) => setTabField(t, "targets", (v) => v))).toBe(before);
  });
});

describe("clearClassBound", () => {
  it("drops sets, legacy raids, exotic and Spirit pair, keeping the rest", () => {
    const cleared = clearClassBound(picked);
    expect(cleared).toMatchObject({
      setReqs: {},
      raidReqs: {},
      exoticName: null,
      exoticPerks: [null, null],
    });
    expect(cleared.targets).toBe(picked.targets);
  });

  it("clears a tab whose only class-bound pick is a legacy raid", () => {
    expect(clearClassBound({ ...DEFAULT_TAB, raidReqs: { vow: 1 } }).raidReqs).toEqual({});
  });

  it("is a no-op on a tab with nothing class-bound", () => {
    const tab = { ...DEFAULT_TAB, targets: [0, 50, 0, 0, 0, 0] };
    expect(clearClassBound(tab)).toBe(tab);
    const before = state(DEFAULT_TAB, tab);
    expect(updateTabs(before, "both", clearClassBound)).toBe(before);
  });
});

describe("theorySnapshot / tabFromSnapshot", () => {
  const tab: TabSelections = {
    ...picked,
    raidReqs: {},
    activeSubclass: "Void",
    fragSel: { ...DEFAULT_TAB.fragSel, Void: new Set([7, 8]), Solar: new Set([9]) },
  };

  it("round-trips the tab's inputs with its subclass's fragments", () => {
    const back = tabFromSnapshot(theorySnapshot(tab, tab.exoticName));
    expect({ ...back, fragSel: undefined }).toEqual({ ...tab, fragSel: undefined });
    expect([...back.fragSel.Void]).toEqual([7, 8]);
    expect(back.fragSel.Solar.size).toBe(0);
  });

  it("stores the resolved exotic, and no Spirit perks without one", () => {
    const s = theorySnapshot(tab, null);
    expect(s.exoticName).toBeNull();
    expect(s.exoticPerks).toEqual([null, null]);
  });
});

describe("theoryToBuilds", () => {
  const theory: TabSelections = {
    targets: [150, 0, 100, 0, 0, 30],
    major: 3,
    setReqs: { 11: 2, 22: 2 },
    raidReqs: {},
    exoticName: "Spirit of the Star-Eater",
    exoticPerks: [5, 6],
    activeSubclass: "Solar",
    fragSel: { ...DEFAULT_TAB.fragSel, Solar: new Set([1, 2]), Void: new Set([3]) },
  };
  const before: BuilderTabs = { mode: "theoretical", actual: picked, theoretical: theory };

  it("copies every Theoretical selection into Builds and opens it", () => {
    const after = theoryToBuilds(before, theory.setReqs);
    expect(after.mode).toBe("actual");
    expect(after.actual).toEqual({ ...theory, raidReqs: {} });
    expect(after.actual.fragSel.Void).toEqual(new Set([3]));
  });

  it("leaves Theoretical as it is", () => {
    expect(theoryToBuilds(before, theory.setReqs).theoretical).toBe(theory);
  });

  it("clears the Builds-only legacy raid requirements", () => {
    expect(picked.raidReqs).toEqual({ dsc: 2 });
    expect(theoryToBuilds(before, theory.setReqs).actual.raidReqs).toEqual({});
  });

  it("takes the set bonuses Theoretical searches with, not its raw ones", () => {
    expect(theoryToBuilds(before, { 22: 2 }).actual.setReqs).toEqual({ 22: 2 });
  });

  it("clears a Builds pick that Theoretical doesn't have", () => {
    const after = theoryToBuilds({ ...before, theoretical: DEFAULT_TAB }, DEFAULT_TAB.setReqs);
    expect(after.actual.exoticName).toBeNull();
    expect(after.actual.exoticPerks).toEqual([null, null]);
    expect(after.actual.setReqs).toEqual({});
    expect(after.actual.targets).toEqual(DEFAULT_TAB.targets);
  });
});
