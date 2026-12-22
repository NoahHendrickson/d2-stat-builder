import { test, expect, describe } from "vitest";
import {
  pickLiveSpares,
  planEquipBatches,
  planSpares,
  planTransfers,
  stateFromItem,
  type EquipItemState,
} from "./equip-plan";
import type { DestinyItemResponse } from "bungie-api-ts/destiny2";

const TARGET = "char-A";

function item(over: Partial<EquipItemState>): EquipItemState {
  return { itemInstanceId: "i1", itemHash: 111, location: "vault", ...over };
}

test("piece already on the target character needs no transfer", () => {
  expect(
    planTransfers(
      [
        item({ location: "inventory", characterId: TARGET }),
        item({ location: "equipped", characterId: TARGET }),
      ],
      TARGET,
    ),
  ).toEqual([]);
});

test("vault piece takes one hop to the target", () => {
  expect(planTransfers([item({ itemInstanceId: "v1", itemHash: 42 })], TARGET)).toEqual([
    { itemId: "v1", itemReferenceHash: 42, transferToVault: false, characterId: TARGET },
  ]);
});

test("piece on another character takes two hops through the vault", () => {
  expect(
    planTransfers(
      [item({ itemInstanceId: "o1", itemHash: 7, location: "inventory", characterId: "char-B" })],
      TARGET,
    ),
  ).toEqual([
    { itemId: "o1", itemReferenceHash: 7, transferToVault: true, characterId: "char-B" },
    { itemId: "o1", itemReferenceHash: 7, transferToVault: false, characterId: TARGET },
  ]);
});

test("postmaster piece on the target is pulled, then needs nothing else", () => {
  expect(
    planTransfers([item({ itemInstanceId: "p1", itemHash: 5, location: "inventory", characterId: TARGET, postmaster: true })], TARGET),
  ).toEqual([{ itemId: "p1", itemReferenceHash: 5, transferToVault: false, characterId: TARGET, pull: true }]);
});

test("postmaster piece on another character is pulled there, then hops through the vault", () => {
  expect(
    planTransfers([item({ itemInstanceId: "p2", itemHash: 5, location: "inventory", characterId: "char-B", postmaster: true })], TARGET),
  ).toEqual([
    { itemId: "p2", itemReferenceHash: 5, transferToVault: false, characterId: "char-B", pull: true },
    { itemId: "p2", itemReferenceHash: 5, transferToVault: true, characterId: "char-B" },
    { itemId: "p2", itemReferenceHash: 5, transferToVault: false, characterId: TARGET },
  ]);
});

test("mixed set plans each piece independently, in order", () => {
  const actions = planTransfers(
    [
      item({ itemInstanceId: "a", characterId: undefined }), // vault
      item({ itemInstanceId: "b", location: "equipped", characterId: TARGET }), // no-op
      item({ itemInstanceId: "c", location: "inventory", characterId: "char-B" }), // 2 hops
    ],
    TARGET,
  );
  expect(actions.map((a) => [a.itemId, a.transferToVault])).toEqual([
    ["a", false],
    ["c", true],
    ["c", false],
  ]);
});

test("equip batches put legendaries first so a different-slot exotic can come off", () => {
  const items: EquipItemState[] = [
    item({ itemInstanceId: "helm", isExotic: true }),
    item({ itemInstanceId: "chest" }),
    item({ itemInstanceId: "subclass" }),
  ];
  expect(planEquipBatches(["helm", "chest", "subclass"], items)).toEqual({
    first: ["chest", "subclass"],
    second: ["helm"],
  });
});

test("no exotic means a single batch", () => {
  expect(planEquipBatches(["a", "b"], [item({ itemInstanceId: "a" }), item({ itemInstanceId: "b" })])).toEqual({
    first: ["a", "b"],
    second: [],
  });
});

describe("planSpares", () => {
  const piece = (over: Partial<SparePieceLike>): SparePieceLike => ({
    instanceId: "x",
    itemHash: 1,
    slot: "helmet",
    location: "inventory",
    characterId: TARGET,
    isExotic: false,
    ...over,
  });
  type SparePieceLike = Parameters<typeof planSpares>[0] extends Iterable<infer T> ? T : never;

  test("lists unequipped same-slot pieces on the target, legendaries first, capped", () => {
    const staged = item({ itemInstanceId: "new-helm", itemHash: 9, location: "vault" });
    const pieces = [
      piece({ instanceId: "new-helm", itemHash: 9, location: "vault", characterId: undefined }),
      piece({ instanceId: "exotic", isExotic: true }),
      piece({ instanceId: "leg-1" }),
      piece({ instanceId: "worn", location: "equipped" }), // equipped: never a spare
      piece({ instanceId: "kept", locked: true }), // locked: the player's "keep this"
      piece({ instanceId: "mail", postmaster: true }), // postmaster: can't be transferred
      piece({ instanceId: "arms", slot: "arms" }), // wrong slot
      piece({ instanceId: "other-char", characterId: "char-B" }),
      piece({ instanceId: "leg-2" }),
      piece({ instanceId: "leg-3" }),
    ];
    expect(planSpares(pieces, [staged], TARGET)).toEqual({
      "new-helm": [
        { itemInstanceId: "leg-1", itemHash: 1, location: "inventory", characterId: TARGET },
        { itemInstanceId: "leg-2", itemHash: 1, location: "inventory", characterId: TARGET },
        { itemInstanceId: "leg-3", itemHash: 1, location: "inventory", characterId: TARGET },
      ],
    });
  });

  test("a postmaster piece on the target gets spares: the pull lands in its slot", () => {
    const mail = item({ itemInstanceId: "mail", location: "inventory", characterId: TARGET, postmaster: true });
    const pieces = [piece({ instanceId: "mail", postmaster: true }), piece({ instanceId: "leg-1" })];
    expect(planSpares(pieces, [mail], TARGET)).toEqual({
      mail: [{ itemInstanceId: "leg-1", itemHash: 1, location: "inventory", characterId: TARGET }],
    });
  });

  test("skips items already on the target, items not in the armory, and never offers a staged piece", () => {
    const onTarget = item({ itemInstanceId: "here", location: "inventory", characterId: TARGET });
    const subclass = item({ itemInstanceId: "subclass", location: "inventory", characterId: "char-B" });
    const fromVault = item({ itemInstanceId: "v", location: "vault" });
    const pieces = [
      piece({ instanceId: "here" }),
      piece({ instanceId: "v", location: "vault", characterId: undefined }),
      piece({ instanceId: "also-staged" }),
    ];
    expect(
      planSpares(pieces, [onTarget, subclass, fromVault, item({ itemInstanceId: "also-staged", location: "inventory", characterId: TARGET })], TARGET),
    ).toEqual({});
  });
});

describe("pickLiveSpares", () => {
  const HELMET_BUCKET = 3448274439;
  const live = (id: string, extra: { bucketHash?: number; state?: number; transferStatus?: number } = {}) => ({
    itemHash: 1,
    itemInstanceId: id,
    bucketHash: HELMET_BUCKET,
    state: 0,
    transferStatus: 0,
    ...extra,
  });
  const ids = (picked: EquipItemState[]) => picked.map((p) => p.itemInstanceId);

  test("keeps unlocked pieces ahead of locked ones even when Bungie lists them last", () => {
    const items = [
      live("locked-1", { state: 1 }),
      live("locked-2", { state: 1 | 4 }), // locked + masterworked
      live("locked-3", { state: 1 }),
      live("unlocked-1"),
      live("unlocked-2", { state: 4 }), // masterworked, not locked
    ];
    expect(ids(pickLiveSpares(items, HELMET_BUCKET, TARGET, new Set(), 3))).toEqual([
      "unlocked-1",
      "unlocked-2",
      "locked-1",
    ]);
  });

  test("offers only transferable, unexcluded pieces in the slot's bucket, up to the limit", () => {
    const items = [
      live("arms", { bucketHash: 3551918588 }), // wrong slot
      live("mail", { bucketHash: 215593132 }), // postmaster (Lost Items) — can't be transferred
      live("untransferable", { transferStatus: 2 }),
      { ...live("no-instance"), itemInstanceId: undefined },
      live("tried"),
      live("a"),
      live("b"),
    ];
    expect(pickLiveSpares(items, HELMET_BUCKET, TARGET, new Set(["tried"]), 1)).toEqual([
      { itemInstanceId: "a", itemHash: 1, location: "inventory", characterId: TARGET },
    ]);
  });
});

describe("stateFromItem", () => {
  const before = item({ location: "inventory", characterId: "char-B", slot: "helmet" });
  const answer = (location: number, characterId?: string, isEquipped = false) =>
    ({ characterId, item: { data: { location } }, instance: { data: { isEquipped } } }) as unknown as DestinyItemResponse;

  test.each([
    ["the vault", answer(2), { location: "vault", characterId: undefined, postmaster: false }],
    ["a character", answer(1, TARGET), { location: "inventory", characterId: TARGET, postmaster: false }],
    ["worn", answer(1, TARGET, true), { location: "equipped", characterId: TARGET, postmaster: false }],
    ["the postmaster", answer(4, TARGET), { location: "inventory", characterId: TARGET, postmaster: true }],
  ])("reads an item in %s, keeping the rest", (_, response, where) => {
    expect(stateFromItem(response, before)).toEqual({ ...before, ...where });
  });

  test("says nothing when Bungie doesn't", () => {
    expect(stateFromItem(undefined, before)).toBeUndefined();
    expect(stateFromItem(answer(1), before)).toBeUndefined();
    expect(stateFromItem(answer(0, TARGET), before)).toBeUndefined();
  });
});
