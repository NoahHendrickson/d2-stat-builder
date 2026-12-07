import { describe, expect, it } from "vitest";
import { emptyFacets, pieceMatchesFilters, type FacetFilters } from "../armor-table/filters";
import { armorFarmOptions, dropMissingPicks } from "./armor-filters";
import type { ArmorFarmEntry } from "./types";

const entry = (id: string, over: Partial<ArmorFarmEntry> = {}): ArmorFarmEntry => ({
  kind: "armor",
  version: 1,
  id,
  createdAt: 1,
  classType: 1,
  slot: "helmet",
  archetype: "Gunner",
  primary: 1,
  secondary: 2,
  rolls: [{ tertiary: 3, tuned: null }],
  setHash: 10,
  setName: "Techsec",
  ignoredInstanceIds: [],
  ...over,
});

const LIST = [
  entry("a"),
  entry("b", { slot: "classItem", classType: 2 }),
  entry("c", { setHash: 20, setName: "AION Renewal", archetype: "Brawler" }),
  entry("d", { setHash: 20, setName: "AION Renewal", slot: "arms", classType: 0 }),
];
const noName = () => undefined;
const shown = (over: Partial<FacetFilters>) =>
  LIST.filter((e) => pieceMatchesFilters(e, undefined, { ...emptyFacets(), ...over })).map((e) => e.id);

describe("armor Farm list filters", () => {
  it("filters entries by set, slot, class and archetype", () => {
    expect(shown({})).toEqual(["a", "b", "c", "d"]);
    expect(shown({ setHashes: [20] })).toEqual(["c", "d"]);
    expect(shown({ slots: ["helmet"] })).toEqual(["a", "c"]);
    expect(shown({ classes: [0, 2] })).toEqual(["b", "d"]);
    expect(shown({ archetypes: ["Brawler"] })).toEqual(["c"]);
  });

  it("combines the filters", () => {
    expect(shown({ setHashes: [20], slots: ["helmet"], classes: [1], archetypes: ["Brawler"] })).toEqual(["c"]);
    expect(shown({ setHashes: [10], archetypes: ["Brawler"] })).toEqual([]);
  });
});

describe("armorFarmOptions", () => {
  it("offers only what's on the list, sets and archetypes by name, slots and classes in game order", () => {
    expect(armorFarmOptions(LIST, noName)).toEqual({
      setHashes: [
        { value: 20, label: "AION Renewal", count: 2 },
        { value: 10, label: "Techsec", count: 2 },
      ],
      slots: [
        { value: "helmet", label: "Helmet" },
        { value: "arms", label: "Arms" },
        { value: "classItem", label: "Class Item" },
      ],
      classes: [
        { value: 0, label: "Titan" },
        { value: 1, label: "Hunter" },
        { value: 2, label: "Warlock" },
      ],
      archetypes: [
        { value: "Brawler", label: "Brawler" },
        { value: "Gunner", label: "Gunner" },
      ],
    });
  });

  it("names a set whose entry was saved without one", () => {
    const unnamed = entry("x", { setName: undefined });
    const label = (entries: ArmorFarmEntry[], name: (hash: number) => string | undefined) =>
      armorFarmOptions(entries, name).setHashes.map((o) => o.label);
    expect(label([unnamed, entry("a")], noName)).toEqual(["Techsec"]);
    expect(label([unnamed], () => "From the manifest")).toEqual(["From the manifest"]);
    expect(label([unnamed], noName)).toEqual(["Unknown set"]);
  });
});

describe("dropMissingPicks", () => {
  it("drops a pick once its last entry is gone, and keeps the rest", () => {
    const filters = { ...emptyFacets(), setHashes: [10, 20], classes: [1], archetypes: ["Brawler"] };
    const left = armorFarmOptions([entry("a")], noName);
    expect(dropMissingPicks(filters, left)).toEqual({ ...emptyFacets(), setHashes: [10], classes: [1] });
  });

  it("returns the same filters while every pick is still on the list", () => {
    const filters = { ...emptyFacets(), setHashes: [20], slots: ["arms" as const] };
    expect(dropMissingPicks(filters, armorFarmOptions(LIST, noName))).toBe(filters);
  });
});
