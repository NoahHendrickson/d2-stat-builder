import { describe, expect, test } from "vitest";
import type { DimLoadout } from "../dim/loadout-link";
import { withLoadoutWeapons } from "./weapons";

describe("withLoadoutWeapons", () => {
  const loadout = {
    equipped: [
      { id: "helm", hash: 10 },
      { id: "old-gun", hash: 20 },
      { id: "12345", hash: 30 },
    ],
  } as DimLoadout;
  const isWeapon = (ref: { hash: number }) => ref.hash === 20 || ref.hash === 21;

  test("swaps the weapon refs and leaves armor and the subclass alone", () => {
    const next = withLoadoutWeapons(loadout, [{ id: "new-gun", hash: 21 }], isWeapon);
    expect(next.equipped).toEqual([
      { id: "helm", hash: 10 },
      { id: "12345", hash: 30 },
      { id: "new-gun", hash: 21 },
    ]);
  });

  test("no weapons makes the loadout armor-only", () => {
    expect(withLoadoutWeapons(loadout, [], isWeapon).equipped).toEqual([
      { id: "helm", hash: 10 },
      { id: "12345", hash: 30 },
    ]);
  });
});
