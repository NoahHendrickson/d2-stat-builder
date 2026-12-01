/**
 * The per-loadout tuning + mod search, shared by the top-N build search (maximize mode)
 * and the ceiling probes (feasible mode). These used to be two hand-mirrored copies in
 * solve.ts; a real bug (an over-reported grenade ceiling) came from them drifting, so the
 * search now exists exactly once.
 */
import type {
  AppliedTuning,
  ModBudget,
  OptimizerPiece,
  PieceTuning,
} from "./types";
// Relative import: this module runs in the worker AND in vitest, which has no "@/" alias.
import { ARTIFICE_MOD_BONUS } from "../armory/stats";
// The stat constants + clamp live in the leaf floors.ts so main-thread code can reach them
// without dragging the tuner into its bundle. Re-export here so existing `./tuning` importers
// keep working.
import { NUM_STATS, NUM_SLOTS, STAT_CAP, clamp } from "./floors";

export { NUM_STATS, NUM_SLOTS, STAT_CAP, clamp };

/** One tuning choice for a piece: its per-stat delta and what to record if picked. */
export interface TuneOption {
  vec: number[];
  applied: AppliedTuning | null;
}

/**
 * The optimizer's view of one piece. projectSlots (ceilings.ts) merges pieces a
 * feasibility probe can't tell apart, and builds that equivalence from every field a
 * probe reads here: a new field that a prune or the tuner starts reading must join its
 * key, or two pieces that differ on it would be merged.
 */
export interface InternalPiece {
  id: string;
  stats: number[];
  exotic: boolean;
  hash?: number;
  setHash?: number;
  /** Artifice piece — contributes a free +3 any-stat mod to the loadout's budget. */
  artifice: boolean;
  /** Power level; undefined for theoretical pieces (see OptimizerPiece.power). */
  power?: number;
  total: number;
  /** Index of the rolled tuned stat (the +5 target), or -1 if the piece can't be tuned. */
  tuned: number;
  /** Tuning choices the optimizer may pick from (always ≥1 — the no-tune option). */
  tuneOpts: TuneOption[];
  /** Best positive tuning contribution reachable per stat (for admissible pruning). */
  tuneStatUpside: number[];
  /**
   * Worst (most negative) tuning contribution per stat over the piece's options — the
   * −5 of a directional that lands here, else 0. The searcher's "could this stat still
   * end up short" test sums these over the pieces not yet tuned.
   */
  tuneStatDownside: number[];
  /**
   * Best realizable total tuning contribution: the max over options of the sum of
   * positive vec components (directional = +5, Balanced = +3, no-tune = 0). Negative
   * components don't count against it — the 0-clamp can absorb them entirely.
   */
  tuneTotalUpside: number;
  /**
   * Best NET total tuning contribution over the piece's options (a directional's +5 and
   * −5 cancel to 0, Balanced nets its +1s). The second admission bound charges each
   * clamp-at-zero absorption once, pool-wide, instead of crediting it per piece.
   */
  tuneNetUpside: number;
  /**
   * Best single-option signed sum over each stat-subset mask (length 2^NUM_STATS = 64).
   * Used by both computeSuffixBounds (floored at 0) and the leaf tuner's joint-mask prune.
   */
  maskTuneUp: Int8Array;
  /** Best single-option sum of positive components over ALL tuneOpts (at most 5). */
  maxPosTune: number;
  /** Bitmask of stats this piece can put a directional +5 on (0 if none, 0x3f if exotic). */
  dirPlusMask: number;
}

/**
 * Points needed to close deficit `d` in a joint-feasibility bound. Stat mods come in
 * 5-point grains, so the deficit rounds up — unless free artifice (+3) mods are
 * reachable, which break the grain; then the raw deficit is the only admissible bound.
 * Every joint prune (searcher, top-N, ceiling probes) must use this one definition.
 */
export const deficitPoints = (d: number, artificeReachable: boolean): number =>
  artificeReachable ? d : Math.ceil(d / 5) * 5;

/**
 * Pre-clamp shortfall of `have` against a stat minimum — the ONE definition of "how far
 * below its minimum is this stat". A zero minimum is always met: realized stats clamp
 * at ≥0, so even a negative pre-clamp value (directional −5 overshoot, negative
 * fragment bonuses) needs no mod points to reach it. Every deficit the solver derives
 * (leaf fast path, slow-path prune, slow-path leaf, both joint min checks) goes through
 * this rule; deriving one inline is how the scattered zero-min bug happened.
 */
export const minShortfall = (min: number, have: number): number =>
  min > 0 && have < min ? min - have : 0;

/**
 * The directional-branching policy: a piece's directional tunes are only worth
 * branching where the +5 can land on a stat that could still be short — a legendary's
 * +5 goes only to its rolled tuned stat, an exotic's flexible slot to any stat.
 *
 * This static form (only a stat with a positive minimum can ever be short) is what the
 * pool-time total-upside bound uses. The leaf searcher applies a strictly tighter
 * dynamic form of the same rule per option (see `createTuningSearcher`: a stat "could
 * be short" only if the pieces still to tune could drag it under its minimum), so the
 * static credit here always over-approximates what the searcher branches — which is
 * what keeps the top-N prune bound admissible.
 */
export function directionalsBranchable(
  exotic: boolean,
  tuned: number,
  short: (s: number) => boolean,
): boolean {
  if (!exotic) return tuned >= 0 && short(tuned);
  for (let s = 0; s < NUM_STATS; s++) if (short(s)) return true;
  return false;
}

/**
 * Shared results for the overwhelmingly common zero-artifice leaf (every all-Tier-5
 * loadout hits assignMods/settleLeaf once per combo, so the zero path must stay
 * allocation-free). Consumers treat outcome arrays as immutable — never write into
 * these. (Worker results are structured-cloned before the UI sees them.)
 */
const ZERO_ARTIFICE_POINTS: number[] = [0, 0, 0, 0, 0, 0];
const NO_ARTIFICE_SLOTS: (number | null)[] = [null, null, null, null, null];

function statTotal(stats: number[]): number {
  let t = 0;
  for (let i = 0; i < NUM_STATS; i++) t += stats[i];
  return t;
}

/**
 * Every tuning option for a piece: no-tune only when it can't be tuned (or tuning is
 * off), else Balanced (+1 to each off-archetype stat) plus directionals (+5 to a tuned
 * stat, −5 to another). "No tune" is omitted for tunable pieces because Balanced weakly
 * dominates it (pure upside, no downside) — unless Balanced itself is disallowed
 * (`allowBalanced` false), in which case no-tune takes its place as the default option
 * the searcher enumerates first.
 *
 * Legendaries can only put the +5 on their one rolled tuned stat. Tier-5 EXOTICS have a
 * flexible tuning slot — their +5 can go to ANY stat — so we generate a directional for
 * every (+stat, −stat) pair.
 */
export function buildTuneOpts(
  tuning: PieceTuning | undefined,
  allow: boolean,
  isExotic: boolean,
  allowBalanced: boolean,
): TuneOption[] {
  if (!allow || !tuning) return [{ vec: [0, 0, 0, 0, 0, 0], applied: null }];
  const opts: TuneOption[] = [];
  if (allowBalanced) {
    const balanced = [0, 0, 0, 0, 0, 0];
    for (const s of tuning.offStats) balanced[s] += 1;
    opts.push({ vec: balanced, applied: { kind: "balanced" } });
  } else {
    opts.push({ vec: [0, 0, 0, 0, 0, 0], applied: null });
  }
  if (tuning.directional === false) return opts;
  const plusStats = isExotic ? [0, 1, 2, 3, 4, 5] : [tuning.tuned];
  for (const plus of plusStats) {
    for (let j = 0; j < NUM_STATS; j++) {
      if (j === plus) continue;
      const vec = [0, 0, 0, 0, 0, 0];
      vec[plus] += 5;
      vec[j] -= 5;
      opts.push({ vec, applied: { kind: "directional", plus, minus: j } });
    }
  }
  return opts;
}

/**
 * Build the optimizer's internal piece representation (tune options + upside bounds).
 *
 * `mins` (the query's minimums, when known at pool-build time) tightens
 * `tuneTotalUpside`: the leaf searcher only ever branches a piece's directionals to
 * bridge a minimum-driven shortfall (`directionalsBranchable` — the same policy object
 * the searcher's `limit` uses). Directionals the searcher can never apply must not
 * inflate the top-N prune bound (the flat +5 credit costs real pruning power). Omitted
 * `mins` falls back to the conservative all-options credit, which is always admissible.
 */
export function makeInternalPiece(
  p: OptimizerPiece,
  allowTuning: boolean,
  allowBalanced: boolean,
  mins?: number[],
): InternalPiece {
  const tuneOpts = buildTuneOpts(p.tuning, allowTuning, p.exotic, allowBalanced);
  // A Balanced-only piece has no directional, so no tuned stat to branch on.
  const dirTuned = p.tuning && p.tuning.directional !== false ? p.tuning.tuned : -1;
  // Same policy as the searcher's directional branching, evaluated statically: a stat
  // can only ever be short if its minimum is positive. Omitted mins ⇒ conservative
  // (credit every option), which is always admissible.
  const dirReachable =
    mins === undefined ||
    directionalsBranchable(p.exotic, dirTuned, (s) => mins[s] > 0);
  const tuneStatUpside = new Array(NUM_STATS).fill(0);
  const tuneStatDownside = new Array(NUM_STATS).fill(0);
  let tuneTotalUpside = 0;
  let tuneNetUpside = 0;
  let maxPosTune = 0;
  let dirPlusMask = 0;
  const NUM_MASKS = 1 << NUM_STATS;
  const maskTuneUp = new Int8Array(NUM_MASKS).fill(-128);
  maskTuneUp[0] = 0;
  const optMaskSum = new Int8Array(NUM_MASKS);
  for (const opt of tuneOpts) {
    let optTotal = 0;
    let optNet = 0;
    const vec = opt.vec;
    for (let s = 0; s < NUM_STATS; s++) {
      // Per-stat upside stays unconditioned: ceiling probes raise minimums past the
      // query's, so canReachMin/suffixUp must keep crediting every option's +5.
      if (vec[s] > tuneStatUpside[s]) tuneStatUpside[s] = vec[s];
      if (vec[s] < tuneStatDownside[s]) tuneStatDownside[s] = vec[s];
      // Positive components only: a directional's −5 can be fully absorbed by the
      // 0-clamp (the minus stat is already ≤0 at the leaf), so a signed sum would
      // undercount its realizable gain and make the top-N prune bound inadmissible.
      if (vec[s] > 0) optTotal += vec[s];
      optNet += vec[s];
    }
    if (optTotal > maxPosTune) maxPosTune = optTotal;
    if (opt.applied?.kind === "directional") {
      dirPlusMask |= 1 << opt.applied.plus;
    }
    for (let m = 1; m < NUM_MASKS; m++) {
      const low = m & -m;
      const v = optMaskSum[m ^ low] + vec[31 - Math.clz32(low)];
      optMaskSum[m] = v;
      if (v > maskTuneUp[m]) maskTuneUp[m] = v;
    }
    if (opt.applied?.kind === "directional" && !dirReachable) continue;
    if (optTotal > tuneTotalUpside) tuneTotalUpside = optTotal;
    if (optNet > tuneNetUpside) tuneNetUpside = optNet;
  }
  return {
    id: p.id,
    stats: p.stats,
    exotic: p.exotic,
    hash: p.hash,
    setHash: p.setHash,
    artifice: p.artifice ?? false,
    power: p.power,
    total: statTotal(p.stats),
    tuned: allowTuning ? dirTuned : -1,
    tuneOpts,
    tuneStatUpside,
    tuneStatDownside,
    tuneTotalUpside,
    tuneNetUpside,
    maskTuneUp,
    maxPosTune,
    dirPlusMask,
  };
}

/**
 * Cheapest assignment of major (+10) / minor (+5) stat mods — plus free artifice (+3)
 * mods from artifice pieces — covering every stat's deficit within the budgets.
 * Covering prefers majors, then minors, then artifice: an artifice mod left unspent
 * here is worth a full +3 to the maximize dump, while a stat mod left unspent is worth
 * nothing (mods are only ever socketed to cover targets). Returns per-stat mod points,
 * artifice points, and counts, or null if infeasible.
 *
 * CONTRACT with the admission bound (bounds.ts, `MAX_MOD_OVERSHOOT` = 9): the stat-mod
 * points placed on a stat never exceed its deficit by more than 9 — majors first (at most
 * ⌈d/10⌉, so ≤ 9 over), then minors (≤ 4 over). Reordering minors before majors, or
 * covering with more points than the deficit needs, would silently make that bound
 * inadmissible (results change with no type error); tuning.test.ts pins the overshoot.
 */
export function assignMods(
  deficits: number[],
  maxMajor: number,
  maxMinor: number,
  maxArtifice = 0,
): {
  points: number[];
  usedMajor: number;
  usedMinor: number;
  artificePoints: number[];
  usedArtifice: number;
} | null {
  const major = new Array(NUM_STATS).fill(0);
  const minor = new Array(NUM_STATS).fill(0);

  // Zero-artifice recursion, kept as a separate loop shape on purpose: it runs once
  // per enumerated combo (the solver's hottest call), so it must cost exactly what it
  // did before artifice existed. The three-resource variant below is the same search
  // with the artifice dimension added — a fix to one covering rule belongs in BOTH.
  const rec2 = (s: number, majorsLeft: number, minorsLeft: number): boolean => {
    if (s === NUM_STATS) return true;
    const need = deficits[s];
    if (need <= 0) return rec2(s + 1, majorsLeft, minorsLeft);
    const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
    for (let a = maxA; a >= 0; a--) {
      const remainder = need - a * 10;
      const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
      if (b > minorsLeft) continue;
      major[s] = a;
      minor[s] = b;
      if (rec2(s + 1, majorsLeft - a, minorsLeft - b)) return true;
    }
    major[s] = 0;
    minor[s] = 0;
    return false;
  };

  if (maxArtifice === 0) {
    if (!rec2(0, maxMajor, maxMinor)) return null;
    return {
      points: major.map((a, i) => a * 10 + minor[i] * 5),
      usedMajor: major.reduce((x, y) => x + y, 0),
      usedMinor: minor.reduce((x, y) => x + y, 0),
      artificePoints: ZERO_ARTIFICE_POINTS, // shared — treated as immutable
      usedArtifice: 0,
    };
  }

  const artifice = new Array(NUM_STATS).fill(0);
  const rec3 = (
    s: number,
    majorsLeft: number,
    minorsLeft: number,
    artLeft: number,
  ): boolean => {
    if (s === NUM_STATS) return true;
    const need = deficits[s];
    if (need <= 0) return rec3(s + 1, majorsLeft, minorsLeft, artLeft);
    const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
    for (let a = maxA; a >= 0; a--) {
      const afterMajor = need - a * 10;
      const maxC = Math.min(
        artLeft,
        afterMajor > 0 ? Math.ceil(afterMajor / 3) : 0,
      );
      const minC =
        afterMajor > minorsLeft * 5
          ? Math.ceil((afterMajor - minorsLeft * 5) / 3)
          : 0;
      for (let c = minC; c <= maxC; c++) {
        const remainder = afterMajor - c * 3;
        const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
        if (b > minorsLeft) continue;
        major[s] = a;
        minor[s] = b;
        artifice[s] = c;
        if (rec3(s + 1, majorsLeft - a, minorsLeft - b, artLeft - c)) return true;
      }
    }
    major[s] = 0;
    minor[s] = 0;
    artifice[s] = 0;
    return false;
  };

  if (!rec3(0, maxMajor, maxMinor, maxArtifice)) return null;
  return {
    points: major.map((a, i) => a * 10 + minor[i] * 5),
    usedMajor: major.reduce((x, y) => x + y, 0),
    usedMinor: minor.reduce((x, y) => x + y, 0),
    artificePoints: artifice.map((c: number) => c * ARTIFICE_MOD_BONUS),
    usedArtifice: artifice.reduce((x: number, y: number) => x + y, 0),
  };
}

/**
 * maximize: find the highest-total feasible tuning + mod assignment.
 * feasible: stop at the FIRST feasible one (an existence probe — same nullability,
 * cheaper search).
 */
export type TuningMode = "maximize" | "feasible";

export interface TuningOutcome {
  total: number;
  stats: number[];
  tuningBonus: number[];
  applied: (AppliedTuning | null)[];
  modBonus: number[];
  modsUsed: { major: number; minor: number };
  /** Points each stat gained from artifice +3 mods (covering + maximize dump). */
  artificeBonus: number[];
  /** Per slot: the stat the piece's artifice +3 went to (null = not artifice / unspent). */
  artifice: (number | null)[];
}

/**
 * Pick the tuning (+ mods) for a full loadout. Model (confirmed with Noah): every
 * tunable piece takes Balanced (+1 to each off-archetype stat) as free upside, and a
 * directional tune (+5 tuned / −5 chosen) is spent only to bridge a minimum that
 * Balanced can't reach. So Balanced-everywhere is the answer whenever it already meets
 * the minimums (the common, O(pieces) case); only when it falls short is the directional
 * search run (branch-and-bound, Balanced enumerated first per piece). When Balanced
 * Tuning is disallowed (`allowBalancedTuning` false), tuneOpts[0] is the no-tune option
 * instead, and the same structure holds: untuned-everywhere unless a directional is
 * needed to bridge a minimum.
 *
 * Completeness of the directional search: a piece's directional (+5 on stat `t`) is
 * branched at a node iff `t` COULD still end up short at a leaf below it with the piece
 * left on its default option — i.e. `mins[t] > 0` and the current accumulation plus the
 * default's contribution plus the WORST tuning the not-yet-tuned pieces can do to `t`
 * (`tuneStatDownside`, the −5s) is still under `mins[t]`. If instead `t` is guaranteed
 * to meet its minimum under every completion, swapping that directional for the default
 * never hurts: `t` stays at/over its minimum (no new deficit), the −5 stat gains 5 and
 * the off-archetype stats gain their +1s (deficits only shrink), so the directional is
 * dominated and skipping it loses nothing. The test must be evaluated at EACH node, not
 * frozen at the fast path: choosing a directional on one piece drops that piece's
 * Balanced +1s, which can push a stat that was fine under Balanced-everywhere one point
 * short, and only a compensating directional on a later piece can bridge that. (A
 * frozen Balanced-time mask forbade exactly that compensating tune — a real rejected
 * build, the 2026-09-21 review's finding 1.)
 *
 * The factory owns the search's scratch arrays, so a caller allocates them once and pays
 * nothing per leaf. `sum` is the chosen pieces' summed base stats; `mins` the per-stat
 * minimums to meet (the caller may mutate and re-call — probes do). `onTick` (optional)
 * fires every `TICK_NODES` directional-search nodes so a long leaf can't outrun its
 * caller's deadline unnoticed — the tuner never aborts a leaf itself (a leaf is bounded),
 * the caller decides after the leaf returns.
 */
export const TICK_NODES = 1024;

/**
 * Shared sentinel returned when a leaf IS feasible (so the caller still increments
 * `combosValid`) but its best reachable total cannot beat `minTotal` (the heap's worst):
 * zero arrays allocated. Consumers MUST check `outcome.total > heap.worst` before
 * reading its arrays (already how solve.ts gates heap insertion).
 */
const REJECTED_OUTCOME: TuningOutcome = {
  total: -Infinity,
  stats: ZERO_ARTIFICE_POINTS,
  tuningBonus: ZERO_ARTIFICE_POINTS,
  applied: [null, null, null, null, null],
  modBonus: ZERO_ARTIFICE_POINTS,
  modsUsed: { major: 0, minor: 0 },
  artificeBonus: ZERO_ARTIFICE_POINTS,
  artifice: NO_ARTIFICE_SLOTS,
};

export function createTuningSearcher(
  frag: number[],
  mods: ModBudget,
  onTick?: () => void,
): (
  chosen: InternalPiece[],
  sum: number[],
  mins: number[],
  mode: TuningMode,
  minTotal?: number,
) => TuningOutcome | null {
  const maxModPoints = mods.major * 10 + mods.minor * 5;
  const aug = new Array<number>(NUM_STATS).fill(0);
  const deficits = new Array<number>(NUM_STATS).fill(0);
  const curApplied: (AppliedTuning | null)[] = new Array(NUM_SLOTS).fill(null);
  const artificePoints = new Array<number>(NUM_STATS).fill(0);
  // Zero-allocation scratch for mod assignment (replaces per-leaf assignMods allocations).
  const asgMajor = new Int32Array(NUM_STATS);
  const asgMinor = new Int32Array(NUM_STATS);
  const asgArt = new Int32Array(NUM_STATS);
  const asgPoints = new Int32Array(NUM_STATS);
  const asgArtPoints = new Int32Array(NUM_STATS);
  let asgUsedMajor = 0;
  let asgUsedMinor = 0;
  let asgUsedArt = 0;

  const rec2Scratch = (s: number, majorsLeft: number, minorsLeft: number): boolean => {
    if (s === NUM_STATS) return true;
    const need = deficits[s];
    if (need <= 0) {
      asgMajor[s] = 0;
      asgMinor[s] = 0;
      return rec2Scratch(s + 1, majorsLeft, minorsLeft);
    }
    const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
    for (let a = maxA; a >= 0; a--) {
      const remainder = need - a * 10;
      const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
      if (b > minorsLeft) continue;
      asgMajor[s] = a;
      asgMinor[s] = b;
      if (rec2Scratch(s + 1, majorsLeft - a, minorsLeft - b)) return true;
    }
    asgMajor[s] = 0;
    asgMinor[s] = 0;
    return false;
  };

  const rec3Scratch = (
    s: number,
    majorsLeft: number,
    minorsLeft: number,
    artLeft: number,
  ): boolean => {
    if (s === NUM_STATS) return true;
    const need = deficits[s];
    if (need <= 0) {
      asgMajor[s] = 0;
      asgMinor[s] = 0;
      asgArt[s] = 0;
      return rec3Scratch(s + 1, majorsLeft, minorsLeft, artLeft);
    }
    const maxA = Math.min(majorsLeft, Math.ceil(need / 10));
    for (let a = maxA; a >= 0; a--) {
      const afterMajor = need - a * 10;
      const maxC = Math.min(
        artLeft,
        afterMajor > 0 ? Math.ceil(afterMajor / 3) : 0,
      );
      const minC =
        afterMajor > minorsLeft * 5
          ? Math.ceil((afterMajor - minorsLeft * 5) / 3)
          : 0;
      for (let c = minC; c <= maxC; c++) {
        const remainder = afterMajor - c * 3;
        const b = remainder > 0 ? Math.ceil(remainder / 5) : 0;
        if (b > minorsLeft) continue;
        asgMajor[s] = a;
        asgMinor[s] = b;
        asgArt[s] = c;
        if (rec3Scratch(s + 1, majorsLeft - a, minorsLeft - b, artLeft - c)) return true;
      }
    }
    asgMajor[s] = 0;
    asgMinor[s] = 0;
    asgArt[s] = 0;
    return false;
  };

  const assignModsScratch = (maxArtifice: number): boolean => {
    if (maxArtifice === 0) {
      if (!rec2Scratch(0, mods.major, mods.minor)) return false;
      let uMaj = 0;
      let uMin = 0;
      for (let s = 0; s < NUM_STATS; s++) {
        const a = asgMajor[s];
        const b = asgMinor[s];
        asgPoints[s] = a * 10 + b * 5;
        uMaj += a;
        uMin += b;
      }
      asgUsedMajor = uMaj;
      asgUsedMinor = uMin;
      asgUsedArt = 0;
      return true;
    }
    if (!rec3Scratch(0, mods.major, mods.minor, maxArtifice)) return false;
    let uMaj = 0;
    let uMin = 0;
    let uArt = 0;
    for (let s = 0; s < NUM_STATS; s++) {
      const a = asgMajor[s];
      const b = asgMinor[s];
      const c = asgArt[s];
      asgPoints[s] = a * 10 + b * 5;
      asgArtPoints[s] = c * ARTIFICE_MOD_BONUS;
      uMaj += a;
      uMin += b;
      uArt += c;
    }
    asgUsedMajor = uMaj;
    asgUsedMinor = uMin;
    asgUsedArt = uArt;
    return true;
  };

  // suffixUp[i][s] = max tuning upside to stat s reachable from chosen pieces i..4.
  const suffixUp: number[][] = Array.from({ length: NUM_SLOTS + 1 }, () =>
    new Array(NUM_STATS).fill(0),
  );
  // suffixDown[i][s] = the worst (most negative) tuning contribution to stat s the
  // chosen pieces i..4 could make — what the could-be-short test charges.
  const suffixDown: number[][] = Array.from({ length: NUM_SLOTS + 1 }, () =>
    new Array(NUM_STATS).fill(0),
  );
  // suffixMaskUp[i] = max joint signed tuning contribution pieces i..4 can make to the
  // sum of all positive-minimum stats M (no phantom +5 to every stat from one exotic).
  const suffixMaskUp = new Int32Array(NUM_SLOTS + 1);
  // suffixPosUp[i] = max positive tuning sum pieces i..4 can contribute to ANY subset S.
  const suffixPosUp = new Int32Array(NUM_SLOTS + 1);
  // Indices of stats with mins[s] > 0 for the current leaf call.
  const activeMins = new Int32Array(NUM_STATS);
  let activeMinCount = 0;
  let activeMinSum = 0;
  let tickNodes = 0;
  // Artifice-dump DP scratch (see dumpArtifice): at most one leftover mod per slot.
  const dumpBest = new Array(NUM_SLOTS + 1).fill(0);
  const dumpNext = new Array(NUM_SLOTS + 1).fill(0);
  const dumpChoice: number[][] = Array.from({ length: NUM_STATS }, () =>
    new Array(NUM_SLOTS + 1).fill(0),
  );

  interface Winner {
    total: number;
    modBonus: number[];
    usedMajor: number;
    usedMinor: number;
    applied: (AppliedTuning | null)[];
    tuningBonus: number[];
    artificeBonus: number[];
  }

  // Hoisted slow-path state: `rec` is created ONCE per searcher instead of per leaf,
  // eliminating closure + `__name` allocations on every slow-path leaf.
  let curChosen!: InternalPiece[];
  let curSum!: number[];
  let curMins!: number[];
  let curMode: TuningMode = "maximize";
  let curArtCount = 0;
  let curArtReachable = false;
  let curMaxLeafPoints = 0;
  let curWinner: Winner | null = null;
  let curFoundAny = false;
  let curBestThreshold = -Infinity;

  /**
   * Maximize-mode leftover dump: every unspent artifice mod is worth up to +3 to the
   * total (artifice is free and piece-intrinsic — it is always socketed in practice), so
   * place the leftovers where they raise the CLAMPED total the most. Clamped gain is what
   * matters, not raw headroom: a stat sitting below zero (negative fragments) has the
   * most "room" under the cap yet gains nothing until it climbs back over zero, and a
   * stat two under the cap gains only two. Mods interact (two +3s on a stat at −4 gain
   * 2 together, 0 each alone), so this is an exact DP over "k mods on stat s" — at most
   * five mods over six stats, trivially small. Mods that can't gain anything anywhere
   * are left unplaced. Mutates `art` in place; `base` is the stat value before artifice.
   */
  const dumpArtifice = (base: number[], art: number[], leftovers: number): void => {
    if (leftovers <= 0) return;
    const n = leftovers;
    // dumpBest[j] = best clamped gain using AT MOST j mods over the stats seen so far.
    for (let j = 0; j <= n; j++) dumpBest[j] = 0;
    for (let s = 0; s < NUM_STATS; s++) {
      const v = base[s] + art[s];
      const before = clamp(v);
      for (let j = 0; j <= n; j++) {
        let best = dumpBest[j];
        let pick = 0;
        for (let k = 1; k <= j; k++) {
          const g = dumpBest[j - k] + clamp(v + k * ARTIFICE_MOD_BONUS) - before;
          if (g > best) {
            best = g;
            pick = k;
          }
        }
        dumpNext[j] = best;
        dumpChoice[s][j] = pick;
      }
      for (let j = 0; j <= n; j++) dumpBest[j] = dumpNext[j];
    }
    let j = n;
    for (let s = NUM_STATS - 1; s >= 0; s--) {
      const k = dumpChoice[s][j];
      if (k > 0) {
        art[s] += k * ARTIFICE_MOD_BONUS;
        j -= k;
      }
    }
  };

  /** Per-slot artifice picks from the per-stat points: hand stats out to artifice pieces in slot order. */
  const artificeSlots = (
    chosen: InternalPiece[],
    art: number[],
  ): (number | null)[] => {
    // Nothing spent (the common zero-artifice leaf) — share, don't allocate.
    if (art === ZERO_ARTIFICE_POINTS) return NO_ARTIFICE_SLOTS;
    const queue: number[] = [];
    for (let s = 0; s < NUM_STATS; s++) {
      for (let n = 0; n < art[s] / ARTIFICE_MOD_BONUS; n++) queue.push(s);
    }
    if (queue.length === 0) return NO_ARTIFICE_SLOTS;
    return Array.from({ length: NUM_SLOTS }, (_, i) =>
      chosen[i].artifice && queue.length ? (queue.shift() as number) : null,
    );
  };

  const makeOutcome = (
    chosen: InternalPiece[],
    sum: number[],
    w: Winner,
  ): TuningOutcome => {
    const stats = new Array<number>(NUM_STATS);
    for (let s = 0; s < NUM_STATS; s++) {
      stats[s] = clamp(
        sum[s] + frag[s] + w.tuningBonus[s] + w.modBonus[s] + w.artificeBonus[s],
      );
    }
    return {
      total: w.total,
      stats,
      tuningBonus: w.tuningBonus,
      applied: w.applied,
      modBonus: w.modBonus,
      modsUsed: { major: w.usedMajor, minor: w.usedMinor },
      artificeBonus: w.artificeBonus,
      artifice: artificeSlots(chosen, w.artificeBonus),
    };
  };

  /**
   * Finish a leaf whose mods were assigned into the scratch buffers: record the covering
   * artifice points into `artificePoints`, dump leftovers in maximize mode, and return
   * the leaf's clamped total. Shared by the fast path and the slow-path leaf.
   */
  const settleLeaf = (artCount: number, mode: TuningMode): number => {
    let total = 0;
    if (artCount === 0) {
      // The overwhelmingly common leaf (all-Tier-5 loadout): identical math to the
      // pre-artifice solver, nothing extra touched.
      for (let s = 0; s < NUM_STATS; s++) {
        total += clamp(aug[s] + asgPoints[s]);
      }
      return total;
    }
    for (let s = 0; s < NUM_STATS; s++) artificePoints[s] = asgArtPoints[s];
    if (mode === "maximize") {
      // `deficits` is dead once assignModsScratch succeeded — reuse it as the dump's
      // clamp base (aug + assigned mod points).
      for (let s = 0; s < NUM_STATS; s++) deficits[s] = aug[s] + asgPoints[s];
      dumpArtifice(deficits, artificePoints, artCount - asgUsedArt);
    }
    for (let s = 0; s < NUM_STATS; s++) {
      total += clamp(aug[s] + asgPoints[s] + artificePoints[s]);
    }
    return total;
  };

  const rec = (i: number, anyNonDefault: boolean): void => {
    if (onTick && (++tickNodes & (TICK_NODES - 1)) === 0) onTick();
    if (i === NUM_SLOTS) {
      // The all-default combination already failed in the fast path — never re-test it.
      if (!anyNonDefault) return;
      for (let s = 0; s < NUM_STATS; s++) {
        deficits[s] = minShortfall(curMins[s], aug[s]);
      }
      if (!assignModsScratch(curArtCount)) return;
      const total = settleLeaf(curArtCount, curMode);
      curFoundAny = true;
      if (curMode === "maximize" && total <= curBestThreshold) return;
      curBestThreshold = total;
      const tuningBonus = new Array<number>(NUM_STATS);
      const modBonus = new Array<number>(NUM_STATS);
      for (let s = 0; s < NUM_STATS; s++) {
        tuningBonus[s] = aug[s] - curSum[s] - frag[s];
        modBonus[s] = asgPoints[s];
      }
      curWinner = {
        total,
        modBonus,
        usedMajor: asgUsedMajor,
        usedMinor: asgUsedMinor,
        applied: curApplied.slice(),
        tuningBonus,
        // settleLeaf leaves the artifice scratch untouched on the zero path — share.
        artificeBonus:
          curArtCount === 0 ? ZERO_ARTIFICE_POINTS : artificePoints.slice(),
      };
      return;
    }
    // 1. Joint signed sum over ALL positive-minimum stats M: every feasible leaf satisfies
    //    Σ_{s∈M} (aug_leaf[s] + mods[s] + art[s]) ≥ Σ_{s∈M} mins[s], and each remaining
    //    piece contributes at most one option's signed sum over M.
    if (activeMinCount >= 2) {
      let maskAug = 0;
      for (let a = 0; a < activeMinCount; a++) maskAug += aug[activeMins[a]];
      const maskGap = activeMinSum - maskAug - suffixMaskUp[i];
      if (maskGap > 0 && deficitPoints(maskGap, curArtReachable) > curMaxLeafPoints) return;
    }
    // 2. Per-stat + short-subset joint-feasibility prune.
    const sUp = suffixUp[i];
    let needed = 0;
    let shortSum = 0;
    let shortCount = 0;
    for (let a = 0; a < activeMinCount; a++) {
      const s = activeMins[a];
      const m = curMins[s];
      const av = aug[s];
      if (av < m) {
        shortSum += m - av;
        shortCount++;
        const d = m - (av + sUp[s]);
        if (d > 0) {
          needed += deficitPoints(d, curArtReachable);
          if (needed > curMaxLeafPoints) return;
        }
      }
    }
    if (shortCount >= 2) {
      const posGap = shortSum - suffixPosUp[i];
      if (posGap > 0 && deficitPoints(posGap, curArtReachable) > curMaxLeafPoints) return;
    }
    // Branch-and-bound on the best reachable total (maximize only). Once feasibility
    // is already proven (`curFoundAny`), we can prune against `curBestThreshold` (at least
    // `minTotal`), skipping ties and suboptimal leaves that can never enter the heap.
    if (curMode === "maximize" && curFoundAny) {
      let ub = curMaxLeafPoints;
      for (let s = 0; s < NUM_STATS; s++) ub += clamp(aug[s] + sUp[s]);
      if (ub <= curBestThreshold) return;
    }
    // The default option (opts[0]) is always enumerated, first. A directional is
    // branched only if its +5 stat COULD still be short at a leaf below this node with
    // this piece on its default — otherwise the default dominates it (factory doc).
    const opts = curChosen[i].tuneOpts;
    const def = opts[0].vec;
    const sDownNext = suffixDown[i + 1];
    const sUpNext = suffixUp[i + 1];
    const artDump = curArtCount * ARTIFICE_MOD_BONUS;
    // Per +5 stat: whether a "plain" minus has already been branched (bit = plus).
    let plainSeen = 0;
    for (let o = 0; o < opts.length; o++) {
      // Feasible mode early-exits at the first feasible leaf found.
      if (curMode === "feasible" && curWinner) return;
      const opt = opts[o];
      const ap = opt.applied;
      if (ap !== null && ap.kind === "directional") {
        const plus = ap.plus;
        const m = curMins[plus];
        if (m <= 0 || aug[plus] + def[plus] + sDownNext[plus] >= m) continue;
        // Plain-minus dominance (see comment above).
        const minus = ap.minus;
        if (
          curMins[minus] <= 0 &&
          aug[minus] + sDownNext[minus] >= 5 &&
          aug[minus] + sUpNext[minus] + artDump <= STAT_CAP
        ) {
          if (plainSeen & (1 << plus)) continue;
          plainSeen |= 1 << plus;
        }
      }
      curApplied[i] = ap;
      const v = opt.vec;
      for (let s = 0; s < NUM_STATS; s++) aug[s] += v[s];
      rec(i + 1, anyNonDefault || o > 0);
      for (let s = 0; s < NUM_STATS; s++) aug[s] -= v[s];
    }
  };

  return (chosen, sum, mins, mode, minTotal = -Infinity) => {
    let artCount = 0;
    for (let i = 0; i < NUM_SLOTS; i++) if (chosen[i].artifice) artCount++;
    const maxLeafPoints = maxModPoints + artCount * ARTIFICE_MOD_BONUS;
    // Fast path: each piece's default option (tuneOpts[0] — Balanced when allowed, else
    // the no-tune option). If that already clears the minimums, it's this loadout's best
    // tuning — return without touching directionals.
    for (let s = 0; s < NUM_STATS; s++) aug[s] = sum[s] + frag[s];
    for (let i = 0; i < NUM_SLOTS; i++) {
      const def = chosen[i].tuneOpts[0];
      curApplied[i] = def.applied;
      const v = def.vec;
      for (let s = 0; s < NUM_STATS; s++) aug[s] += v[s];
    }
    let hasDeficit = false;
    for (let s = 0; s < NUM_STATS; s++) {
      const d = minShortfall(mins[s], aug[s]);
      deficits[s] = d;
      if (d > 0) hasDeficit = true;
    }
    let fastOk: boolean;
    if (!hasDeficit) {
      for (let s = 0; s < NUM_STATS; s++) {
        asgPoints[s] = 0;
        asgArtPoints[s] = 0;
      }
      asgUsedMajor = 0;
      asgUsedMinor = 0;
      asgUsedArt = 0;
      fastOk = true;
    } else {
      fastOk = assignModsScratch(artCount);
    }
    if (fastOk) {
      const total = settleLeaf(artCount, mode);
      if (mode === "maximize" && total <= minTotal) return REJECTED_OUTCOME;
      const tuningBonus = new Array<number>(NUM_STATS);
      const modBonus = new Array<number>(NUM_STATS);
      for (let s = 0; s < NUM_STATS; s++) {
        tuningBonus[s] = aug[s] - sum[s] - frag[s];
        modBonus[s] = asgPoints[s];
      }
      return makeOutcome(chosen, sum, {
        total,
        modBonus,
        usedMajor: asgUsedMajor,
        usedMinor: asgUsedMinor,
        applied: curApplied.slice(),
        tuningBonus,
        // settleLeaf leaves the artifice scratch untouched on the zero path — share.
        artificeBonus:
          artCount === 0 ? ZERO_ARTIFICE_POINTS : artificePoints.slice(),
      });
    }

    // Slow path: the default option falls short of a minimum — branch the directional
    // tunes (each one only where its +5 stat could still be short: see the factory doc).
    activeMinCount = 0;
    activeMinSum = 0;
    let activeMinMask = 0;
    for (let s = 0; s < NUM_STATS; s++) {
      const m = mins[s];
      if (m > 0) {
        activeMins[activeMinCount++] = s;
        activeMinSum += m;
        activeMinMask |= 1 << s;
      }
    }
    // If NO chosen piece can put a directional +5 on any positive-minimum stat, no
    // non-default branch will ever be entered (and the all-default branch just failed).
    const allDirMask =
      chosen[0].dirPlusMask |
      chosen[1].dirPlusMask |
      chosen[2].dirPlusMask |
      chosen[3].dirPlusMask |
      chosen[4].dirPlusMask;
    if ((allDirMask & activeMinMask) === 0) return null;

    // Pre-check the joint signed-sum bound over activeMinMask before allocating/filling
    // suffixUp and suffixDown: uses O(1) precomputed piece.maskTuneUp[activeMinMask].
    const artReachable = artCount > 0;
    if (activeMinCount >= 2) {
      let maskBase = 0;
      for (let a = 0; a < activeMinCount; a++) {
        const s = activeMins[a];
        maskBase += sum[s] + frag[s];
      }
      const totalMaskUp =
        chosen[0].maskTuneUp[activeMinMask] +
        chosen[1].maskTuneUp[activeMinMask] +
        chosen[2].maskTuneUp[activeMinMask] +
        chosen[3].maskTuneUp[activeMinMask] +
        chosen[4].maskTuneUp[activeMinMask];
      const gap = activeMinSum - maskBase - totalMaskUp;
      if (gap > 0 && deficitPoints(gap, artReachable) > maxLeafPoints) return null;
    }

    // Reset the fast path's accumulation: rec() re-adds every piece's tuning (the
    // default option is tuneOpts[0]), so aug must restart at sum+frag or it would be
    // double-counted (the exact drift bug that once over-reported a ceiling).
    for (let s = 0; s < NUM_STATS; s++) {
      aug[s] = sum[s] + frag[s];
      suffixUp[NUM_SLOTS][s] = 0;
      suffixDown[NUM_SLOTS][s] = 0;
    }
    suffixMaskUp[NUM_SLOTS] = 0;
    suffixPosUp[NUM_SLOTS] = 0;
    for (let i = NUM_SLOTS - 1; i >= 0; i--) {
      const piece = chosen[i];
      const pUp = piece.tuneStatUpside;
      const pDown = piece.tuneStatDownside;
      const nextUp = suffixUp[i + 1];
      const nextDown = suffixDown[i + 1];
      const curUp = suffixUp[i];
      const curDown = suffixDown[i];
      for (let s = 0; s < NUM_STATS; s++) {
        curUp[s] = nextUp[s] + pUp[s];
        curDown[s] = nextDown[s] + pDown[s];
      }
      suffixMaskUp[i] = suffixMaskUp[i + 1] + piece.maskTuneUp[activeMinMask];
      suffixPosUp[i] = suffixPosUp[i + 1] + piece.maxPosTune;
    }

    curChosen = chosen;
    curSum = sum;
    curMins = mins;
    curMode = mode;
    curArtCount = artCount;
    curArtReachable = artReachable;
    curMaxLeafPoints = maxLeafPoints;
    curWinner = null;
    curFoundAny = false;
    curBestThreshold = minTotal;
    rec(0, false);

    if (curWinner) return makeOutcome(chosen, sum, curWinner);
    return curFoundAny ? REJECTED_OUTCOME : null;
  };
}
