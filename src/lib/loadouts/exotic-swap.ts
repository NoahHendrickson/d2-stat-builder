// Making way for a loadout's exotic, for weapons and armor alike.

import type { LoadoutWeapon } from "../armory/weapons";

export function planWeaponSwap(
  weapons: readonly LoadoutWeapon[], owned: readonly LoadoutWeapon[], character: { id: string; classType: number },
) {
  return planExoticSwap(weapons, owned.filter(w =>
    (w.classType === undefined || w.classType === character.classType) &&
    (w.characterId === character.id || w.transferable !== false)), character.id);
}

/** The bit of a weapon or armor piece the swap reads. */
export interface ExoticSwapItem {
  instanceId: string;
  name: string;
  slot: string;
  isExotic: boolean;
  location: "equipped" | "inventory" | "vault";
  characterId?: string;
  power?: number;
  postmaster?: boolean;
}

export interface ExoticSwap<T> {
  /** What to equip: the loadout's items, after any legendary that takes the old exotic off. */
  equip: readonly T[];
  /** Why the loadout's exotic can't go on, when nothing can take the other one's place. */
  blocked?: string;
}

/**
 * Only one exotic weapon and one exotic armor piece can be equipped, and Bungie's equip
 * call won't take the old one off for us (error 1641). When the loadout brings an exotic
 * but leaves alone the slot the character's current exotic sits in, pick a legendary for
 * that slot to equip first: one already on the character if there is one, else from the
 * vault, else from another character; the strongest of those. Nothing to do when the
 * loadout fills that slot itself, or carries no exotic.
 *
 * Call it once for weapons and once for armor; armor in `owned` must be the character's class.
 */
export function planExoticSwap<T extends ExoticSwapItem>(
  loadoutItems: readonly T[],
  owned: readonly T[],
  characterId: string,
): ExoticSwap<T> {
  const incoming = loadoutItems.find((i) => i.isExotic);
  if (!incoming) return { equip: loadoutItems };
  const filled = new Set(loadoutItems.map((i) => i.slot));
  const blocker = owned.find(
    (i) =>
      i.isExotic &&
      i.location === "equipped" &&
      i.characterId === characterId &&
      i.instanceId !== incoming.instanceId &&
      !filled.has(i.slot),
  );
  if (!blocker) return { equip: loadoutItems };

  const rank = (i: T) => (i.characterId === characterId ? 0 : i.location === "vault" ? 1 : 2);
  const [swap] = owned
    .filter(
      (i) =>
        i.slot === blocker.slot &&
        !i.isExotic &&
        !i.postmaster &&
        // Equipped elsewhere can't be transferred; equipped here would be the blocker.
        i.location !== "equipped",
    )
    .sort((a, b) => rank(a) - rank(b) || (b.power ?? 0) - (a.power ?? 0));
  return swap
    ? { equip: [swap, ...loadoutItems] }
    : { equip: loadoutItems, blocked: `${blocker.name} is equipped and nothing else can take its slot` };
}
