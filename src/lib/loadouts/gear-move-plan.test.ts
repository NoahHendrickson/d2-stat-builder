import { describe, expect, test } from "vitest";
import type { LoadoutWeapon } from "../armory/weapons";
import { planRotation } from "./set-rotation";
import type { SetSlotPlan } from "./slot-match";
import { TIER_EXOTIC } from "../armory/stats";
import { BUCKETS } from "../inventory/buckets";
import type { InventoryItem, ManagerCharacter, ManagerInventory } from "../inventory/build";
import { describeLeft, leftNotes, planGearMoves, roomMoves, roomNotes, wantedGear } from "./gear-move-plan";

const gun = (key: string, extra: Partial<InventoryItem> = {}): InventoryItem => ({
  key,
  instanceId: key,
  itemHash: 1,
  name: key,
  typeName: "Hand Cannon",
  itemType: 3,
  classType: 3,
  tierType: 5,
  bucketHash: BUCKETS.kinetic,
  quantity: 1,
  power: 400,
  locked: false,
  masterworked: false,
  crafted: false,
  enhanced: false,
  deepsight: false,
  transferStatus: 0,
  ...extra,
});
const helm = (key: string, classType = 1) => gun(key, { bucketHash: BUCKETS.helmet, classType, itemType: 2 });

const character = (id: string, classType: number, extra: Partial<ManagerCharacter> = {}): ManagerCharacter => ({
  id,
  classType,
  raceType: 0,
  light: 0,
  emblemBackgroundPath: "",
  emblemPath: "",
  dateLastPlayed: "",
  stats: {},
  equipped: {},
  inventory: {},
  postmaster: [],
  ...extra,
});
const guns = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => gun(`${prefix}${i}`, { power: 400 + i }));
const kinetic = (items: InventoryItem[]) => ({ [BUCKETS.kinetic]: items });

function inv(characters: ManagerCharacter[], vault: InventoryItem[] = [], vaultCapacity = 700): ManagerInventory {
  const byBucket: Record<number, InventoryItem[]> = {};
  for (const v of vault) (byBucket[v.bucketHash] ??= []).push(v);
  return {
    characters,
    vault: byBucket,
    vaultCount: vault.length,
    vaultCapacity,
    account: {},
    accountCapacity: {},
    currencies: [],
  };
}

/** Plan moving `ids` to the Hunter "H"; each move as "item->place", prep steps included. */
function plan(inventory: ManagerInventory, ids: string[]) {
  const { moves, left } = planGearMoves(
    inventory,
    ids.map((instanceId) => ({ instanceId, name: instanceId })),
    "H",
    { annotations: {} },
  );
  const steps = moves.flatMap((m) => m.steps);
  expect(steps.some((s) => s.to.kind === "character" && s.to.equipped)).toBe(false);
  return {
    steps: steps.map((s) => `${s.item.key}->${s.to.kind === "vault" ? "vault" : s.to.characterId}`),
    left: left.map((l) => `${l.name}: ${l.reason}`),
  };
}

describe("planGearMoves", () => {
  test("brings gear from the vault, another character and the postmasters; skips what's there", () => {
    const i = inv(
      [
        character("H", 1, {
          equipped: { [BUCKETS.kinetic]: gun("worn") },
          inventory: kinetic([gun("carried")]),
          postmaster: [gun("mail")],
        }),
        character("T", 0, { inventory: kinetic([gun("titans")]), postmaster: [gun("titan mail")] }),
      ],
      [gun("vaulted")],
    );
    expect(plan(i, ["worn", "carried", "vaulted", "titans", "mail", "titan mail"])).toEqual({
      steps: ["vaulted->H", "titans->H", "mail->H", "titan mail->H"],
      left: [],
    });
  });

  test("skips missing and wrong-class gear and frees a worn weapon", () => {
    const i = inv(
      [character("H", 1), character("T", 0, { equipped: { [BUCKETS.kinetic]: gun("titans") }, inventory: kinetic([gun("spare")]) })],
      [helm("titan helm", 0), gun("optional", { bucketHash: BUCKETS.energy })],
    );
    expect(plan(i, ["gone", "titan helm"])).toEqual({
      steps: [],
      left: [
        "gone: No longer in your inventory",
        "titan helm: Your Hunter can't wear",
      ],
    });
    // Apply can free the required gun before risking a refused optional withdrawal.
    const apply = planGearMoves(i, [gun("titans"), gun("optional")], "H", { annotations: {} });
    expect(apply.moves[0].steps[0].replaces?.key).toBe("titans");
    expect(apply.moves.map(m => m.item.key)).toEqual(["titans", "optional"]);
  });

  describe("freeing a worn item", () => {
    const exotic = { tierType: TIER_EXOTIC };
    const locked = { locked: true };
    const on = (id: string) => ({ kind: "character" as const, characterId: id, equipped: false });
    const inVault = { kind: "vault" as const };
    /** Free the Titan's gun for the Hunter: what the Titan equips instead, and where it was. */
    function standIn({ carried = [], vault = [], hunter = [], energy, reserved }: {
      carried?: InventoryItem[]; vault?: InventoryItem[]; hunter?: InventoryItem[]; energy?: InventoryItem; reserved?: string[];
    }) {
      const i = inv([character("H", 1, { inventory: kinetic(hunter) }), character("T", 0, {
        equipped: Object.fromEntries([gun("worn"), ...(energy ? [energy] : [])].map(i => [i.bucketHash, i])), inventory: kinetic(carried),
      })], vault);
      const { moves, left } = planGearMoves(i, [gun("worn")], "H", { annotations: {} }, { applying: true, needs: reserved });
      if (left.length) return left[0].reason;
      const steps = moves[0].steps;
      expect(steps.at(-1)).toMatchObject({ item: { key: "worn" }, to: { characterId: "H" } });
      expect(steps.filter(s => s.replaces)).toMatchObject([{ replaces: { key: "worn" }, to: { characterId: "T", equipped: true } }]);
      return steps.slice(0, -1).map(s => `${s.item.key} ${s.place.kind === "vault" ? "vault" : (s.place as { characterId: string }).characterId}`);
    }

    test("prefers unlocked, then locked, then exotic; carried before the vault before another character", () => {
      const carried = [gun("exotic", exotic), gun("locked", locked), gun("spare")];
      const vault = [gun("v-locked", locked), gun("v-spare")];
      expect(standIn({ carried, vault })).toEqual(["spare T"]);
      expect(standIn({ carried: carried.slice(0, 2), vault })).toEqual(["v-spare vault", "v-spare T"]);
      expect(standIn({ carried: carried.slice(0, 2), vault: vault.slice(0, 1) })).toEqual(["locked T"]);
      expect(standIn({ carried: carried.slice(0, 1), vault: vault.slice(0, 1) })).toEqual(["v-locked vault", "v-locked T"]);
      expect(standIn({ carried: carried.slice(0, 1) })).toEqual(["exotic T"]);
      expect(standIn({ hunter: [gun("mine")] })).toEqual(["mine H", "mine T"]);
    });

    test("never uses the loadout's own gear, or a second exotic", () => {
      expect(standIn({ carried: [gun("needed")], vault: [gun("v-spare")], reserved: ["needed"] })).toEqual(["v-spare vault", "v-spare T"]);
      const energy = gun("other", { ...exotic, bucketHash: BUCKETS.energy });
      expect(standIn({ carried: [gun("exotic", exotic)], vault: [gun("v-spare")], energy })).toEqual(["v-spare vault", "v-spare T"]);
      expect(standIn({ carried: [gun("exotic", exotic)], energy })).toBe("Nothing else to equip in that slot on your Titan");
      // One that can't be transferred only has to be equipped where it is.
      const bound = gun("bound", { transferStatus: 2 });
      expect(standIn({ carried: [bound] })).toEqual(["bound T"]);
      expect(standIn({ vault: [bound] })).toMatch(/Nothing else to equip/);
    });

    test("a full slot equips what it carries, and makes room for a fetched spare only if it must", () => {
      const full = guns("t", 9).map(i => ({ ...i, ...locked }));
      expect(standIn({ carried: full, vault: [gun("v-spare")] })).toEqual(["t8 T"]);
      const energy = gun("other", { ...exotic, bucketHash: BUCKETS.energy });
      const exotics = guns("t", 9).map(i => ({ ...i, ...exotic }));
      expect(standIn({ carried: exotics, vault: [gun("v-spare")], energy })).toEqual(["t0 T", "v-spare vault", "v-spare T"]);
    });

    test("an exotic can stand in once the exotic worn beside it has left", () => {
      const energy = (key: string, extra = {}) => gun(key, { ...extra, bucketHash: BUCKETS.energy });
      const i = inv([character("H", 1), character("T", 0, {
        equipped: { [BUCKETS.kinetic]: gun("worn"), [BUCKETS.energy]: energy("worn2", exotic) },
        inventory: { ...kinetic([gun("exotic", exotic)]), [BUCKETS.energy]: [energy("legendary")] },
      })]);
      const { moves, left } = planGearMoves(i, [gun("worn"), energy("worn2")], "H", { annotations: {} });
      expect(left).toEqual([]);
      expect(moves.flatMap(m => m.steps.map(s => s.item.key))).toEqual(["legendary", "worn2", "exotic", "worn"]);

      // The same when the exotic itself first needs a pocket freed on the Hunter.
      const mine = guns("h", 9).map(({ key }) => energy(key));
      Object.assign(i.characters[0], { equipped: { [BUCKETS.energy]: energy("old") }, inventory: { [BUCKETS.energy]: mine } });
      expect(planGearMoves(i, [gun("worn"), energy("worn2"), ...mine], "H", { annotations: {} }, { applying: true }).left).toEqual([]);
    });

    test("fetching a spare doesn't send optional gear ahead of what's needed", () => {
      const i = inv([character("H", 1), character("T", 0, { equipped: { [BUCKETS.kinetic]: gun("worn") } })],
        [gun("spare"), gun("optional", { bucketHash: BUCKETS.energy })]);
      const { moves } = planGearMoves(i, [gun("worn"), gun("optional")], "H", { annotations: {} }, { applying: true });
      expect(moves.map(m => m.item.key)).toEqual(["worn", "optional"]);
    });

    test("armor worn by a second character of the class comes over too", () => {
      const i = inv([character("H", 1), character("H2", 1, { equipped: { [BUCKETS.helmet]: helm("worn") } })],
        [helm("titan's", 0), helm("spare")]);
      const { moves, left } = planGearMoves(i, [helm("worn")], "H", { annotations: {} });
      expect(left).toEqual([]);
      expect(moves[0].steps).toMatchObject([
        { item: { key: "spare" }, place: inVault, to: { characterId: "H2" } },
        { item: { key: "spare" }, place: on("H2"), to: { characterId: "H2", equipped: true }, replaces: { key: "worn" } },
        { item: { key: "worn" }, to: { characterId: "H" } },
      ]);
      expect(roomNotes(roomMoves(moves), i)).toEqual(["Your Hunter equipped spare in place of worn"]);
    });
  });

  test("a full slot sends out its least wanted item, never one of the gear", () => {
    // h0 has the lowest power, so it would go first if it weren't part of the gear.
    const i = inv([character("H", 1, { inventory: kinetic(guns("h", 9)) })], [gun("new")]);
    expect(plan(i, ["new", "h0"])).toEqual({ steps: ["h1->vault", "new->H"], left: [] });
  });

  test("gear later in the list is kept when a postmaster pull makes room on its owner", () => {
    const i = inv([character("H", 1), character("T", 0, { inventory: kinetic(guns("t", 9)), postmaster: [gun("mail")] })]);
    const { steps } = plan(i, ["mail", "t0"]);
    expect(steps).toContain("t0->H");
    expect(steps).not.toContain("t0->vault");
  });

  test("with more than fits in a slot, moves what does and leaves the rest where it is", () => {
    const i = inv(
      [character("H", 1, { inventory: kinetic([gun("g0"), ...guns("h", 8)]) }), character("T", 0, { inventory: kinetic([gun("g10")]) })],
      Array.from({ length: 9 }, (_, n) => gun(`g${n + 1}`)),
    );
    const { steps, left } = plan(i, Array.from({ length: 11 }, (_, n) => `g${n}`));
    expect(steps.filter((s) => s.endsWith("->H"))).toEqual(Array.from({ length: 8 }, (_, n) => `g${n + 1}->H`));
    expect(steps.filter((s) => s.endsWith("->vault")).sort()).toEqual(guns("h", 8).map((h) => `${h.key}->vault`));
    const why = "No room (your Hunter holds 9 unequipped items per slot)";
    expect(left).toEqual([`g9: ${why}`, `g10: ${why}`]);
  });

  test("in a full vault, gear that needs no room goes first and opens the space", () => {
    const i = inv([character("H", 1, { inventory: kinetic(guns("h", 9)) })], [gun("new"), helm("helm")], 2);
    expect(plan(i, ["new", "helm"])).toEqual({ steps: ["helm->H", "h0->vault", "new->H"], left: [] });
  });

  test("ten set items can use the equipped slot without vaulting a match", () => {
    const i = inv([character("H", 1, {
      inventory: kinetic(guns("h", 9)), equipped: { [BUCKETS.kinetic]: gun("old") },
    })], [gun("last")]);
    const gear = [...guns("h", 9), gun("last")];
    const result = planGearMoves(i, gear, "H", { annotations: {} }, { applying: true });
    expect(result.left).toEqual([]);
    expect(result.moves[0].steps.map(s => s.item.key)).toEqual(["h0", "old", "last"]);
    expect(result.moves[0].steps[0].to).toMatchObject({ equipped: true });
  });

  test("Apply uses a required helmet to make room without touching a locked spare", () => {
    const carried = Array.from({ length: 8 }, (_, n) => helm(`h${n}`));
    const last = helm("last");
    const i = inv([character("H", 1, {
      inventory: { [BUCKETS.helmet]: [{ ...helm("spare"), locked: true }, ...carried] },
      equipped: { [BUCKETS.helmet]: helm("old") },
    })], [last]);
    const result = planGearMoves(i, [...carried, last], "H", { annotations: {} }, { applying: true });
    expect(result.left).toEqual([]);
    expect(result.moves.flatMap(m => m.steps)).toMatchObject([
      { item: { key: "h0" }, to: { kind: "character", characterId: "H", equipped: true } },
      { item: { key: "old" }, to: { kind: "vault" } },
      { item: { key: "last" }, to: { kind: "character", characterId: "H" } },
    ]);
    expect(roomMoves(result.moves).map(s => s.item.key)).toEqual(["h0", "old"]);
  });

  test("Apply cannot use a locked spare as the only non-exotic replacement", () => {
    const carried = guns("h", 8).map(item => ({ ...item, tierType: TIER_EXOTIC }));
    const last = gun("last");
    const i = inv([character("H", 1, {
      inventory: kinetic([gun("spare", { locked: true }), ...carried]),
      equipped: { [BUCKETS.kinetic]: gun("old") },
    })], [last]);
    const result = planGearMoves(i, [...carried, last], "H", { annotations: {} }, { applying: true });
    expect(result.moves).toEqual([]);
    expect(result.left).toMatchObject([{ name: "last", reason: expect.stringContaining("Locked gear") }]);
  });

  test("Move gear sends an unlocked spare to the vault before a locked one it wants less", () => {
    const carried = [gun("locked", { locked: true, power: 100 }), ...guns("h", 8)];
    const i = inv([character("H", 1, { inventory: kinetic(carried) })], [gun("new")]);
    const result = planGearMoves(i, [gun("new")], "H", { annotations: {} });
    expect(roomMoves(result.moves).map(s => s.item.key)).toEqual(["h0"]);
  });

  test("with moveLocked, a locked spare leaves a full slot only when nothing else can", () => {
    const exotics = guns("h", 8).map(item => ({ ...item, tierType: TIER_EXOTIC }));
    const stuck = inv([character("H", 1, {
      inventory: kinetic([gun("spare", { locked: true }), ...exotics]),
      equipped: { [BUCKETS.kinetic]: gun("old") },
    })], [gun("last")]);
    const result = planGearMoves(stuck, [...exotics, gun("last")], "H", { annotations: {} }, { applying: true, moveLocked: true });
    expect(result.left).toEqual([]);
    expect(result.moves.flatMap(m => m.steps).map(s => [s.item.key, s.to.kind])).toEqual([["spare", "vault"], ["last", "character"]]);

    // An unlocked spare, or equipping a set item, still comes first.
    const carried = Array.from({ length: 7 }, (_, n) => helm(`h${n}`));
    const roomy = inv([character("H", 1, {
      inventory: { [BUCKETS.helmet]: [{ ...helm("locked"), locked: true }, helm("free"), ...carried] },
      equipped: { [BUCKETS.helmet]: helm("old") },
    })], [helm("last")]);
    const first = planGearMoves(roomy, [...carried, helm("last")], "H", { annotations: {} }, { applying: true, moveLocked: true });
    expect(roomMoves(first.moves).map(s => s.item.key)).toEqual(["free"]);
    roomy.characters[0].inventory[BUCKETS.helmet][1].locked = true;
    const pocket = planGearMoves(roomy, [...carried, helm("last")], "H", { annotations: {} }, { applying: true, moveLocked: true });
    expect(roomMoves(pocket.moves).map(s => s.item.key)).toEqual(["h0", "old"]);
  });

  test("Apply cannot equip a set helmet for another class to free a pocket", () => {
    const titan = helm("titan", 0);
    const last = helm("last");
    const spares = Array.from({ length: 8 }, (_, n) => ({ ...helm(`spare${n}`), locked: true }));
    const i = inv([character("H", 1, {
      inventory: { [BUCKETS.helmet]: [titan, ...spares] },
      equipped: { [BUCKETS.helmet]: helm("old") },
    })], [last]);
    const result = planGearMoves(i, [titan, last], "H", { annotations: {} }, { applying: true });
    expect(result.moves).toEqual([]);
    expect(result.left).toMatchObject([{ name: "last", reason: expect.stringContaining("Locked gear") }]);
  });

  test("Apply leaves an eleventh item behind when every pocket and the worn slot belong to the set", () => {
    const carried = guns("h", 9);
    const worn = gun("worn");
    const last = gun("last");
    const i = inv([character("H", 1, {
      inventory: kinetic(carried), equipped: { [BUCKETS.kinetic]: worn },
    })], [last]);
    const result = planGearMoves(i, [...carried, worn, last], "H", { annotations: {} }, { applying: true });
    expect(result.moves).toEqual([]);
    expect(result.left).toMatchObject([{ name: "last", reason: expect.stringContaining("No room") }]);
  });

  test("a full vault with nowhere to ease it says so", () => {
    const i = inv([character("H", 1, { inventory: kinetic(guns("h", 9)) })], [gun("new")], 1);
    expect(plan(i, ["new"])).toEqual({
      steps: [],
      left: ["new: Vault is full and no character has room to take something out of it"],
    });
  });

  test("ignores items found to be something other than weapons and armor", () => {
    expect(plan(inv([character("H", 1)], [gun("ghost", { bucketHash: BUCKETS.ghost })]), ["ghost"])).toEqual({ steps: [], left: [] });
  });
});

test("wantedGear keeps each weapon and armor piece once, and items known only by id", () => {
  const buckets: Record<number, number> = { 1: BUCKETS.kinetic, 2: BUCKETS.helmet, 3: BUCKETS.subclass };
  const manifest = {
    def: (_table: string, hash: number | undefined) =>
      hash && buckets[hash] ? { displayProperties: { name: `#${hash}` }, inventory: { bucketTypeHash: buckets[hash] } } : undefined,
  } as unknown as Parameters<typeof wantedGear>[1];
  expect(
    wantedGear([{ id: "a", hash: 1 }, { id: "b", hash: 2 }, { hash: 3 }, { id: "a", hash: 1 }, { id: "gone" }], manifest),
  ).toEqual([
    { instanceId: "a", name: "#1" },
    { instanceId: "b", name: "#2" },
    { instanceId: "gone", name: undefined },
  ]);
});

test("notes name every item, even in large sets", () => {
  expect(
    leftNotes([
      ...["a", "b", "c", "d", "e"].map((name) => ({ name, reason: "No room" })),
      { name: "f", reason: "Equipped on your Titan" },
      { reason: "No longer in your inventory" },
    ], inv([])),
  ).toEqual(["a", "b", "c", "d", "e"].map(n => `${n} — No room`).concat("f — Equipped on your Titan", "1 item — No longer in your inventory"));
  const vault = { kind: "vault" } as const;
  expect(roomNotes([{ item: gun("old"), place: { kind: "character", characterId: "H", equipped: false }, to: vault }], inv([]))).toEqual([
    "Sent to the vault to make room: old",
  ]);
});

test("the make-room list excludes the requested item's own transfer hops", () => {
  const item = gun("required");
  const spare = gun("spare");
  const place = { kind: "character" as const, characterId: "A", equipped: false };
  const displace = { item: spare, place, to: { kind: "vault" as const } };
  expect(roomMoves([{ item, steps: [
    displace, { item, place, to: { kind: "vault" } },
    { item, place: { kind: "vault" }, to: { kind: "character", characterId: "B" } },
  ] }])).toEqual([displace]);
});

describe("staging large sets in slot order", () => {
  function hunter(locked: string[] = [], capacity = 700) {
    const helmets = Array.from({ length: 13 }, (_, i) => ({
      ...helm(String(i)), name: "Same name", locked: locked.includes(String(i)), power: i,
    }));
    return inv([character("H", 1, {
      equipped: { [BUCKETS.helmet]: helmets[0] },
      inventory: { [BUCKETS.helmet]: helmets.slice(1, 10) },
    })], helmets.slice(10), capacity);
  }
  function rotate(inventory: ManagerInventory, ids: number[], updates: number[]) {
    const rows = ids.map((id, index) => {
      const gear = [helm(String(id))];
      return { index, gear, kind: updates.includes(index) ? "apply" : "exact",
        resolved: { weapons: [] }, compiled: { equipArmor: gear } };
    }) as unknown as SetSlotPlan[];
    return planRotation(rows, inventory, "H", [], { annotations: {} });
  }

  test("Default needs one finished copy for the matched final, even with three locked matches", () => {
    const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 1, 2, 10];
    const result = rotate(hunter(["0", "8", "9"]), ids, [1, 2, 3, 4, 5, 6, 7]);
    expect(result.left).toEqual([]);
    expect(result.rotation?.map(s => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 16]);
    expect(result.room).toMatchObject([{ beforeSlot: 16, item: { key: "1" }, to: { kind: "vault" } }]);
    expect(result.rotation?.at(-1)?.moves[0].item.key).toBe("10");
  });

  test("keeps later dependencies, locks and the worn piece through successive releases", () => {
    const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0];
    const result = rotate(hunter(["1"]), ids, ids.map((_, i) => i));
    expect(result.room.map(s => s.item.key)).toEqual(["2", "3"]);
    expect(result.rotation?.at(-1)?.gearIds).toEqual(["0"]);
  });

  test("an unrelated spare goes before a lower-power finished copy", () => {
    const result = rotate(hunter(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11], [0, 1, 9, 10]);
    expect(result.room.map(s => s.item.key)).toEqual(["9", "0"]);
  });

  test("a match never releases gear, and a full vault or locked releases block before starting", () => {
    const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    for (const result of [rotate(hunter(), ids, []), rotate(hunter(["0"]), ids, [0, 1]),
      rotate(hunter([], 3), ids, [0, 1])]) {
      expect(describeLeft(result.left[0])).toContain("Slot 11");
      expect(result.left[0].slotIndex).toBe(10);
      expect(result.moves).toEqual([]);
      expect(result.rotation).toBeUndefined();
    }
  });

  test.each(["exact", "relabel-only"])("protects weapons recorded only in the %s final slot", kind => {
    const carried = guns("gun", 9);
    const inventory = inv([character("H", 1, { inventory: kinetic(carried) })], [gun("new")]);
    const [incoming, saved] = ["new", "gun0"].map(instanceId => ({
      instanceId, itemHash: 1, slot: "kinetic", isExotic: false,
    }) as LoadoutWeapon);
    const rows = [
      { index: 0, kind: "apply", resolved: { weapons: [{ weapon: incoming }] }, compiled: { equipArmor: [] } },
      { index: 1, kind, slot: { items: [{ itemInstanceId: saved.instanceId }] },
        resolved: { weapons: [] }, compiled: { equipArmor: [] } },
    ] as unknown as SetSlotPlan[];
    const result = planRotation(rows, inventory, "H", [incoming, saved], { annotations: {} });
    expect(result.room.map(step => step.item.key)).toEqual(["gun1"]);
    expect(result.rotation?.at(-1)?.gearIds).toEqual(["gun0"]);
    expect(result.restoreWeapons).toEqual([{ id: "gun0", hash: 1 }]);
  });

  test("an exotic introduced mid-run needs a legendary in the next slot's omitted position", () => {
    const w = (instanceId: string, slot: string, isExotic = true) =>
      ({ instanceId, slot, isExotic, location: "inventory", characterId: "H" }) as LoadoutWeapon;
    const weapons = [w("first", "kinetic"), w("second", "energy"), w("swap", "kinetic", false)];
    const inventory = inv([character("H", 1, { inventory: {
      ...kinetic([gun("first"), gun("swap")]), [BUCKETS.energy]: [gun("second", { bucketHash: BUCKETS.energy })],
    } })]);
    const rows = weapons.slice(0, 2).map((weapon, index) => ({
      index, kind: "apply", resolved: { weapons: [{ weapon }] }, compiled: { equipArmor: [] },
    })) as unknown as SetSlotPlan[];
    const result = planRotation(rows, inventory, "H", weapons, { annotations: {} });
    expect(result.rotation?.[1].gearIds).toEqual(["swap", "second"]);
    expect(planRotation(rows, inventory, "H", weapons.slice(0, 2), { annotations: {} }).left).toHaveLength(1);
  });
});
