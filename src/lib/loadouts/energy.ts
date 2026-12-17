// Armor-energy bookkeeping shared by the apply planner and the mod picker, so both
// judge "does this mod fit" from the same baseline.

/**
 * Energy used by the sockets we DON'T manage (intrinsics, masterwork, anything not in
 * the piece's mod sockets): the live `energy.used` minus what the managed sockets'
 * current plugs cost. Zero when the piece has no energy data.
 */
export function baselineEnergy(
  energy: { used: number } | undefined,
  currentPlugs: Iterable<number | undefined>,
  costOf: (hash: number) => number,
): number {
  if (!energy) return 0;
  let managed = 0;
  for (const h of currentPlugs) if (h) managed += costOf(h);
  return Math.max(0, energy.used - managed);
}

export function plugEnergyCost(def?: { plug?: { energyCost?: { energyCost?: number } } }) {
  return def?.plug?.energyCost?.energyCost ?? 0;
}

/**
 * Overlaying newer sockets on an older read must also adjust its energy.
 * Otherwise a removed mod still counts as unmanaged energy on the next slot.
 * This estimate stays local, never a confirmed energy receipt.
 */
export function energyWithSockets(
  energy: { capacity: number; used: number } | undefined,
  before: readonly { index: number; plugHash?: number }[],
  after: readonly { plugHash?: number }[],
  cost: (hash: number) => number,
) {
  if (!energy) return;
  let used = energy.used;
  for (const { index, plugHash } of before) {
    const next = after[index]?.plugHash;
    if (plugHash && next && plugHash !== next) used += cost(next) - cost(plugHash);
  }
  return { ...energy, used: Math.max(0, Math.min(energy.capacity, used)) };
}

/**
 * Does applying a loadout reset this socket to its empty plug when the loadout leaves it
 * unfilled? Only when the leftover costs energy (the loadout's own mods may need it) and
 * the socket's empty plug is known. 0-cost tuning / artifice plugs carry stats, so they stay.
 */
export function clearsLeftover(
  current: number | undefined,
  empty: number | undefined,
  costOf: (hash: number) => number,
): boolean {
  return empty !== undefined && current !== undefined && current !== empty && costOf(current) > 0;
}
