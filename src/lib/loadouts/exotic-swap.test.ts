import { describe, expect, test } from "vitest";
import type { LoadoutWeapon } from "../armory/weapons";
import { planExoticSwap } from "./exotic-swap";

const weapon = (instanceId: string, over: Partial<LoadoutWeapon> = {}): LoadoutWeapon => ({
  instanceId,
  itemHash: 1,
  name: instanceId,
  typeName: "Hand Cannon",
  slot: "kinetic",
  isExotic: false,
  location: "vault",
  ...over,
});

describe("planExoticSwap", () => {
  const me = "char-1";
  const equippedExotic = weapon("worn-exotic", {
    slot: "kinetic",
    isExotic: true,
    location: "equipped",
    characterId: me,
  });
  const incoming = weapon("new-exotic", { slot: "power", isExotic: true });
  const equipped = (loadout: LoadoutWeapon[], owned: LoadoutWeapon[]) =>
    planExoticSwap(loadout, owned, me).equip.map((w) => w.instanceId);

  test("nothing to do without an exotic in the loadout", () => {
    expect(equipped([weapon("legendary")], [equippedExotic])).toEqual(["legendary"]);
  });

  test("nothing to do when the loadout fills the equipped exotic's slot itself", () => {
    const kinetic = weapon("kinetic-legendary", { slot: "kinetic" });
    expect(equipped([incoming, kinetic], [equippedExotic, kinetic])).toEqual(["new-exotic", "kinetic-legendary"]);
  });

  test("re-equipping the exotic that is already on is not a conflict", () => {
    expect(equipped([equippedExotic], [equippedExotic])).toEqual(["worn-exotic"]);
  });

  test("prefers a legendary already on the character, then the strongest", () => {
    const owned = [
      equippedExotic,
      weapon("vault-strong", { power: 500 }),
      weapon("here-weak", { location: "inventory", characterId: me, power: 100 }),
      weapon("here-strong", { location: "inventory", characterId: me, power: 300 }),
      weapon("other-exotic", { isExotic: true, location: "inventory", characterId: me }),
      weapon("wrong-slot", { slot: "energy", location: "inventory", characterId: me }),
    ];
    expect(equipped([incoming], owned)).toEqual(["here-strong", "new-exotic"]);
  });

  test("falls back to the vault, another character, a postmaster, then what another character wears", () => {
    const owned = [
      weapon("worn-elsewhere", { location: "equipped", characterId: "char-2" }),
      weapon("lost", { location: "inventory", characterId: me, postmaster: true }),
      weapon("elsewhere", { location: "inventory", characterId: "char-2" }),
      weapon("vaulted", { power: 200 }),
    ];
    const picks = [4, 3, 2, 1].map((n) => equipped([incoming], [equippedExotic, ...owned.slice(0, n)])[0]);
    expect(picks).toEqual(["vaulted", "elsewhere", "lost", "worn-elsewhere"]);
  });

  test("says so when nothing can take the slot", () => {
    expect(planExoticSwap([incoming], [equippedExotic], me)).toEqual({
      equip: [incoming],
      blocked: "worn-exotic is equipped and nothing else can take its slot",
    });
  });
});
