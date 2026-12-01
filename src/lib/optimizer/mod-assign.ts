/**
 * The mod covering search: the cheapest assignment of major (+10) / minor (+5) stat mods,
 * plus free artifice (+3) mods from artifice pieces, that covers every stat's deficit.
 * It runs once per enumerated loadout (the solver's hottest call), so it writes into a
 * caller-owned `ModAssignment` instead of allocating; `assignMods` (tuning.ts) is the
 * allocating wrapper for tests and one-off callers. There is exactly one copy of the
 * covering rule, here.
 */
// Relative imports: this module runs in the worker AND in vitest, which has no "@/" alias.
import { ARTIFICE_MOD_BONUS } from "../armory/stats";
import { NUM_STATS } from "./floors";

/** Where `assignModsInto` writes its answer. Allocate once (createModAssignment), reuse per leaf. */
export interface ModAssignment {
  /** Major (+10) mods per stat. */
  major: Int32Array;
  /** Minor (+5) mods per stat. */
  minor: Int32Array;
  /** Artifice (+3) mods per stat. */
  artifice: Int32Array;
  /** Stat-mod points per stat: major × 10 + minor × 5. */
  points: Int32Array;
  /** Artifice points per stat: artifice × ARTIFICE_MOD_BONUS. */
  artificePoints: Int32Array;
  usedMajor: number;
  usedMinor: number;
  usedArtifice: number;
}

export function createModAssignment(): ModAssignment {
  return {
    major: new Int32Array(NUM_STATS),
    minor: new Int32Array(NUM_STATS),
    artifice: new Int32Array(NUM_STATS),
    points: new Int32Array(NUM_STATS),
    artificePoints: new Int32Array(NUM_STATS),
    usedMajor: 0,
    usedMinor: 0,
    usedArtifice: 0,
  };
}

/**
 * Cover every stat's deficit within the budgets, writing the answer into `out`. Returns
 * false (and leaves `out` unspecified) when no covering exists.
 *
 * Covering prefers majors, then minors, then artifice: an artifice mod left unspent here
 * is worth a full +3 to the maximize dump, while a stat mod left unspent is worth nothing
 * (mods are only ever socketed to cover targets).
 *
 * CONTRACT with the admission bound (bounds.ts, `MAX_MOD_OVERSHOOT` = 9): the stat-mod
 * points placed on a stat never exceed its deficit by more than 9 — majors first (at most
 * ⌈d/10⌉, so ≤ 9 over), then minors (≤ 4 over). Reordering minors before majors, or
 * covering with more points than the deficit needs, would silently make that bound
 * inadmissible (results change with no type error); tuning.test.ts pins the overshoot.
 */
export function assignModsInto(
  out: ModAssignment,
  deficits: ArrayLike<number>,
  maxMajor: number,
  maxMinor: number,
  maxArtifice: number,
): boolean {
  if (maxArtifice === 0) {
    if (!cover2(out, deficits, 0, maxMajor, maxMinor)) return false;
    out.artifice.fill(0);
  } else if (!cover3(out, deficits, 0, maxMajor, maxMinor, maxArtifice)) {
    return false;
  }
  let usedMajor = 0;
  let usedMinor = 0;
  let usedArtifice = 0;
  for (let s = 0; s < NUM_STATS; s++) {
    const a = out.major[s];
    const b = out.minor[s];
    const c = out.artifice[s];
    out.points[s] = a * 10 + b * 5;
    out.artificePoints[s] = c * ARTIFICE_MOD_BONUS;
    usedMajor += a;
    usedMinor += b;
    usedArtifice += c;
  }
  out.usedMajor = usedMajor;
  out.usedMinor = usedMinor;
  out.usedArtifice = usedArtifice;
  return true;
}

// Zero-artifice covering, kept as a separate loop shape on purpose: it runs once per
// enumerated combo, so it must cost exactly what it did before artifice existed. The
// three-resource variant below is the same search with the artifice dimension added —
// a fix to one covering rule belongs in BOTH.
function cover2(
  out: ModAssignment,
  deficits: ArrayLike<number>,
  s: number,
  majorsLeft: number,
  minorsLeft: number,
): boolean {
  if (s === NUM_STATS) return true;
  const need = deficits[s];
  if (need <= 0) {
    out.major[s] = 0;
    out.minor[s] = 0;
    return cover2(out, deficits, s + 1, majorsLeft, minorsLeft);
  }
  const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
  for (let a = maxA; a >= 0; a--) {
    const remainder = need - a * 10;
    const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
    if (b > minorsLeft) continue;
    out.major[s] = a;
    out.minor[s] = b;
    if (cover2(out, deficits, s + 1, majorsLeft - a, minorsLeft - b)) return true;
  }
  out.major[s] = 0;
  out.minor[s] = 0;
  return false;
}

function cover3(
  out: ModAssignment,
  deficits: ArrayLike<number>,
  s: number,
  majorsLeft: number,
  minorsLeft: number,
  artLeft: number,
): boolean {
  if (s === NUM_STATS) return true;
  const need = deficits[s];
  if (need <= 0) {
    out.major[s] = 0;
    out.minor[s] = 0;
    out.artifice[s] = 0;
    return cover3(out, deficits, s + 1, majorsLeft, minorsLeft, artLeft);
  }
  const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
  for (let a = maxA; a >= 0; a--) {
    const afterMajor = need - a * 10;
    const maxC = Math.min(artLeft, afterMajor > 0 ? Math.ceil(afterMajor / 3) : 0);
    // Fewer artifice mods than this leave more than the remaining minors can cover, so
    // start the scan here: it skips only counts the `b > minorsLeft` test would reject.
    const minC = afterMajor > minorsLeft * 5 ? Math.ceil((afterMajor - minorsLeft * 5) / 3) : 0;
    for (let c = minC; c <= maxC; c++) {
      const remainder = afterMajor - c * 3;
      const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
      if (b > minorsLeft) continue;
      out.major[s] = a;
      out.minor[s] = b;
      out.artifice[s] = c;
      if (cover3(out, deficits, s + 1, majorsLeft - a, minorsLeft - b, artLeft - c)) return true;
    }
  }
  out.major[s] = 0;
  out.minor[s] = 0;
  out.artifice[s] = 0;
  return false;
}
