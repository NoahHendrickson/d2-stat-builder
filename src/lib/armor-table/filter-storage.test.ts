import { beforeEach, test, expect } from "vitest";
import { emptyFilters } from "./filters";
import {
  TABLE_SCHEMA_VERSION,
  TABLE_STATE_KEY,
  loadTableState,
  saveTableState,
  type PersistedTableState,
} from "./filter-storage";
import { memoryStorage } from "@/lib/test/memory-storage";

beforeEach(() => {
  (globalThis as { localStorage?: Storage }).localStorage = memoryStorage();
});

function sampleState(): PersistedTableState {
  return {
    version: TABLE_SCHEMA_VERSION,
    filters: {
      search: "ferro",
      classes: [0, 2],
      slots: ["helmet", "classItem"],
      setHashes: [123456],
      archetypes: ["Gunner"],
      tunings: ["none", 4],
      tertiaries: [3],
      armorVersions: ["3.0"],
    },
    sort: [
      {
        key: "archetype",
        kind: "custom",
        order: ["Powerhouse", "Gunner"],
      },
      { key: "stat-super", kind: "dir", asc: false },
    ],
  };
}

test("round-trips a full v4 state", () => {
  saveTableState(sampleState());
  expect(loadTableState()).toEqual(sampleState());
});

test("returns null when absent, corrupt, or a different schema version", () => {
  expect(loadTableState()).toBeNull();
  localStorage.setItem(TABLE_STATE_KEY, "{not json");
  expect(loadTableState()).toBeNull();
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({ ...sampleState(), version: TABLE_SCHEMA_VERSION + 1 }),
  );
  expect(loadTableState()).toBeNull();
});

test("drops invalid and repeated entries and falls back to defaults", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: TABLE_SCHEMA_VERSION,
      filters: {
        search: 7,
        classes: [1, "x", 1],
        slots: ["arms", "boots", 3, "arms"],
        armorVersions: ["3.0", "4.0"],
        tunings: [2, "sometimes"],
      },
      sort: [{ key: "not-a-column", kind: "dir", asc: true }],
    }),
  );
  expect(loadTableState()).toEqual({
    version: TABLE_SCHEMA_VERSION,
    filters: {
      ...emptyFilters(),
      classes: [1],
      slots: ["arms"],
      armorVersions: ["3.0"],
      tunings: [2],
    },
    sort: [{ key: "name", kind: "dir", asc: true }],
  });
});

test("round-trips an explicit empty (unsorted) sort", () => {
  const state = { ...sampleState(), sort: [] };
  saveTableState(state);
  expect(loadTableState()).toEqual(state);
});

test("migrates v3 chain + customOrders into union levels", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: 3,
      filters: emptyFilters(),
      sort: [
        { key: "archetype", asc: true },
        { key: "stat-super", asc: false },
      ],
      customOrders: { archetype: ["Powerhouse", "Gunner"] },
    }),
  );
  expect(loadTableState()).toEqual({
    version: TABLE_SCHEMA_VERSION,
    filters: emptyFilters(),
    sort: [
      {
        key: "archetype",
        kind: "custom",
        order: ["Powerhouse", "Gunner"],
      },
      { key: "stat-super", kind: "dir", asc: false },
    ],
  });
});

test("migrates v2 single-object sort into a one-element chain", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: 2,
      filters: emptyFilters(),
      sort: { key: "stat-super", asc: false },
      customOrders: {},
    }),
  );
  expect(loadTableState()).toEqual({
    version: TABLE_SCHEMA_VERSION,
    filters: emptyFilters(),
    sort: [{ key: "stat-super", kind: "dir", asc: false }],
  });
});

test("migrates v2 null sort to an empty chain", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: 2,
      filters: emptyFilters(),
      sort: null,
      customOrders: {},
    }),
  );
  expect(loadTableState()?.sort).toEqual([]);
});

test("falls back to default sort when saved sort key was removed", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: TABLE_SCHEMA_VERSION,
      filters: emptyFilters(),
      sort: [{ key: "slot", kind: "dir", asc: false }],
    }),
  );
  expect(loadTableState()?.sort).toEqual([
    { key: "name", kind: "dir", asc: true },
  ]);
});

test("dedupes duplicate keys in a nest chain", () => {
  localStorage.setItem(
    TABLE_STATE_KEY,
    JSON.stringify({
      version: TABLE_SCHEMA_VERSION,
      filters: emptyFilters(),
      sort: [
        { key: "archetype", kind: "dir", asc: true },
        { key: "archetype", kind: "dir", asc: false },
        { key: "name", kind: "dir", asc: true },
      ],
    }),
  );
  expect(loadTableState()?.sort).toEqual([
    { key: "archetype", kind: "dir", asc: true },
    { key: "name", kind: "dir", asc: true },
  ]);
});
