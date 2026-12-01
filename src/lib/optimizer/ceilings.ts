import type { ModBudget, OptimizerInput, SetRequirement } from "./types";
import { NUM_SLOTS, NUM_STATS, STAT_CAP, clamp, raiseAchievableFloors } from "./floors";
import { ARTIFICE_MOD_BONUS } from "../armory/stats";
import {
  createTuningSearcher,
  deficitPoints,
  minShortfall,
  type InternalPiece,
  type TuningOutcome,
} from "./tuning";
import {
  buildSlots,
  computeSuffixBounds,
  makeJointMinCheck,
  makeSetCheck,
  nextExoticCount,
  type SuffixBounds,
} from "./bounds";
import { createPowerTracker } from "./power";

/**
 * Wall-clock budget for refining the per-stat ceilings past their seed values. Exact
 * ceilings are cheap on small/loosely-constrained gear (finishes well under this) but can
 * be very expensive on large, tightly-constrained pools — there the refinement stops at
 * the budget and reports the best guaranteed-achievable value found so far.
 */
export const CEILING_BUDGET_MS = 1200;

/** Options for {@link solveCeilings} — an object since later steps grow this list. */
export interface SolveCeilingsOptions {
  /** Ceiling updates as they refine (seed first, then per-stat improvements). */
  onCeilings?: (ceilings: number[]) => void;
  /** Fired on every probe completion (and periodically during long probes). */
  onProbe?: () => void;
  /**
   * Per-stat PROVEN upper bounds from a prior pass over this EXACT input — MUST be genuine
   * proven bounds (same trust contract as `seed`, which must be proven-achievable): a value
   * too low would clamp a real ceiling shut. Each stat's binary search starts with its upper
   * side narrowed to this seed (often already closed against the seed), so a background pass
   * doesn't re-prove what an earlier pass established.
   */
  upperSeed?: number[];
}

const EMPTY_CEILING_STATS: CeilingStats = {
  probes: 0,
  feasible: 0,
  disproven: 0,
  timedOut: 0,
  nodes: 0,
};

/**
 * Ceilings-only entry for the worker's background refinement after a capped search:
 * recompute the per-stat maxima for `input` under a much larger budget, starting from
 * `seed` — proven-achievable values from an earlier full solve of the SAME input. The
 * build list is deliberately NOT recomputed: the UI freezes whatever list the capped
 * search returned (a list must never change under the reader), so post-cap discovery
 * surfaces only through these rising ceilings.
 */
export function solveCeilings(
  input: OptimizerInput,
  seed: number[],
  budgetMs: number,
  opts: SolveCeilingsOptions = {},
): { ceilings: number[]; uppers: number[]; exact: boolean; stats: CeilingStats } {
  const slots = buildSlots(input);
  if (slots.length !== NUM_SLOTS || slots.some((s) => s.length === 0)) {
    // Degenerate pool (empty slot / wrong slot count): the seed values are the only
    // achievable lows we can trust, but NOTHING has been proven about the true maxima here,
    // so the honest upper bound is the trivial-but-always-proven STAT_CAP per stat. That
    // keeps ceilings ≤ uppers with strict inequality where seed < cap, so `exact: false` is
    // self-consistent with the documented equality ⇔ exact invariant (returning uppers = seed
    // would falsely imply the seed had been proven as the maximum).
    return {
      ceilings: seed.slice(0, NUM_STATS),
      uppers: new Array(NUM_STATS).fill(STAT_CAP),
      exact: false,
      stats: EMPTY_CEILING_STATS,
    };
  }
  return runCeilings(input, slots, seed, budgetMs, {
    upperSeed: opts.upperSeed,
    onCeilings: opts.onCeilings,
    onProbe: opts.onProbe,
    reopen: true,
  });
}

/**
 * Instrumentation for a `runCeilings`/`solveCeilings` call — purely observational (never
 * consulted by the solver itself), so later speedups (subset-mask bound, witness harvest,
 * bound carryover) can be judged against a measured baseline instead of vibes.
 * `probes` = binary-search feasibility probes run; `feasible` = probes that found a build;
 * `disproven` = probes that ran to completion without finding one (aborted === false);
 * `timedOut` = probes that hit their fair-share deadline (aborted === true); `nodes` =
 * total DFS nodes visited across every probe. Always `feasible + disproven + timedOut ===
 * probes`.
 */
export interface CeilingStats {
  probes: number;
  feasible: number;
  disproven: number;
  timedOut: number;
  nodes: number;
}

/**
 * Per-stat ceilings for a FEASIBLE query: for each stat `t`, the maximum final value of
 * stat `t` (after fragment + tuning + mods, clamped 0–200) reachable while still meeting
 * the current minimums on the OTHER five stats. Each stat's ceiling is pinned by binary-
 * searching feasibility probes between `seed` (achievable, from the top-N's builds) and
 * the optimistic suffix bound; probes for the six stats are interleaved round-robin under
 * the shared budget (see the scheduling comment below).
 *
 * `uppers` is the PROVEN upper side, tracked separately from the working `optimistic`
 * window: it starts at the suffix bound (itself proven) and shrinks ONLY when a probe
 * runs to completion infeasible (a certified `mid−1` upper), never on a timeout. `exact`
 * is derived from `ceilings[t] === uppers[t]` for every stat — strictly more accurate
 * than incrementally clearing a flag, since a stat whose window closes provenly (or is
 * settled by `upperSeed` with zero probes) is exact even if an unrelated probe timed out.
 * When inexact the ceilings are guaranteed-achievable lower bounds. An infeasible query
 * (no build meets the minimums) yields zeros.
 */
export function runCeilings(
  input: OptimizerInput,
  slots: InternalPiece[][],
  seed: number[],
  budgetMs: number,
  opts: {
    upperSeed?: number[];
    onCeilings?: (ceilings: number[]) => void;
    onProbe?: () => void;
    /**
     * The top-N walk's computeSuffixBounds output for these same slots, reused instead of
     * recomputed. Its top-N option only tightens `suffixTotal`/`tuneCredit`, which the
     * probes never read; every field used here matches an option-less call.
     */
    suffix?: SuffixBounds;
    /**
     * Keep sweeping while budget remains (see the sweep comment below). Off for the
     * inline pass: solve() holds its build list until this returns, and the background
     * phase reopens the windows anyway, seeded with the inline pass's proven uppers.
     */
    reopen?: boolean;
  } = {},
): { ceilings: number[]; uppers: number[]; exact: boolean; stats: CeilingStats } {
  const onProgress = opts.onCeilings;
  const onProbe = opts.onProbe;
  const upperSeed = opts.upperSeed;
  const min = input.minimums;
  const mods: ModBudget = input.mods ?? { major: 0, minor: 0 };
  const maxModPoints = mods.major * 10 + mods.minor * 5;
  const frag = input.fragmentBonus ?? new Array(NUM_STATS).fill(0);
  const reqs: SetRequirement[] = input.setRequirements ?? [];
  const exoticMode = input.exotic?.mode ?? "any";
  const needExotic = exoticMode === "require" || exoticMode === "specific";

  // buildSlots pre-filtered constraint-ineligible exotics (see solve()) — reachability
  // is just p.exotic.
  const { suffixStat, setSuffix, exoticSuffix, subsetSuffix } =
    opts.suffix ?? computeSuffixBounds(slots, reqs, needExotic, (p) => p.exotic);

  const ceiling = seed.slice(0, NUM_STATS);
  const sum = new Array(NUM_STATS).fill(0);
  // Best tuning upside per stat from the pieces chosen so far (keeps the bound admissible).
  const sumTuneUp = new Array(NUM_STATS).fill(0);
  // Artifice pieces chosen so far — each is a free +3 the bounds must account for.
  // Boxed so the shared joint-min check reads the live count.
  const chosenArt = { n: 0 };
  const chosen: InternalPiece[] = new Array(NUM_SLOTS);
  const setCounts = new Array(reqs.length).fill(0);
  // Probe minimums: `min` with one stat temporarily raised during the binary search.
  const probeMins = min.slice(0, NUM_STATS);

  // Armor power range — the same tracker the top-N walk uses (null when none is set).
  const power = createPowerTracker(slots, input.powerRange);

  // The pool a probe walks: `slots` with pieces that are interchangeable FOR THE PROBE
  // collapsed to their first one (see projectSlots). Rebuilt per set of targeted stats.
  let probeSlots: InternalPiece[][] = slots;
  let probeStat = 0;
  const projected = new Map<number, InternalPiece[][]>();
  const reqSets = new Set(reqs.map((r) => r.setHash));
  const projectFor = (mins: number[]): InternalPiece[][] => {
    let mask = 0;
    for (let s = 0; s < NUM_STATS; s++) if (mins[s] > 0) mask |= 1 << s;
    let pool = projected.get(mask);
    if (!pool) {
      pool = projectSlots(slots, mask, reqSets, input.powerRange !== undefined);
      projected.set(mask, pool);
    }
    return pool;
  };

  const canReachSets = makeSetCheck(slots, reqs, setCounts, setSuffix, needExotic);
  // Can every probe minimum still be reached from slot k? Uses the same admissible
  // `subsetSuffix` table as the top-N walk, PLUS pair/triple submask checks involving
  // `probeStat` when ≥3 stats are simultaneously short: a 6-stat mask can hide an
  // impossible pair/triple behind the surplus of the remaining stats.
  const baseJointMin = makeJointMinCheck(
    probeMins,
    sum,
    sumTuneUp,
    frag,
    suffixStat,
    subsetSuffix,
    maxModPoints,
    chosenArt,
  );
  const shortStats = new Int32Array(NUM_STATS);
  const shortVal = new Int32Array(NUM_STATS);
  const subMaskArr = new Int32Array(1 << (NUM_STATS - 1));
  const subSumArr = new Int32Array(1 << (NUM_STATS - 1));
  const canReachMin = (k: number): boolean => {
    if (!baseJointMin(k)) return false;
    const artUp = chosenArt.n;
    const budget = maxModPoints + artUp * ARTIFICE_MOD_BONUS;
    const artReach = artUp > 0;
    const subRow = subsetSuffix[k];
    let nShort = 0;
    let targetShort = 0;
    for (let s = 0; s < NUM_STATS; s++) {
      const sh = minShortfall(probeMins[s], sum[s] + frag[s] + sumTuneUp[s]);
      if (sh > 0) {
        if (s === probeStat) targetShort = sh;
        else {
          shortStats[nShort] = s;
          shortVal[nShort] = sh;
          nShort++;
        }
      }
    }
    // Check every subset of size ≥ 2 containing `probeStat` (up to 30 subsets when all 6
    // stats are short): each is a single O(1) lookup into the precomputed admissible
    // `subsetSuffix[k]`. Base check already covers singletons and the full mask.
    if (targetShort > 0 && nShort >= 2) {
      subMaskArr[0] = 1 << probeStat;
      subSumArr[0] = targetShort;
      let count = 1;
      for (let i = 0; i < nShort; i++) {
        const bit = 1 << shortStats[i];
        const sv = shortVal[i];
        for (let j = 0; j < count; j++) {
          const m = subMaskArr[j] | bit;
          const sh = subSumArr[j] + sv;
          subMaskArr[count + j] = m;
          subSumArr[count + j] = sh;
          const d = sh - subRow[m];
          if (d > 0 && deficitPoints(d, artReach) > budget) return false;
        }
        count <<= 1;
      }
    }
    return true;
  };

  // Is there any valid loadout meeting `probeMins`? Depth-first, early-exiting at the
  // first one found — so a satisfiable probe returns almost immediately. Proving a probe
  // UNsatisfiable can be expensive, so each probe also bails at its own deadline.
  let probeDeadline = 0;
  let aborted = false;
  let nodes = 0;
  let found = false;
  // The full outcome of the build the probe found (stats + mods used), captured so the
  // probe loop can harvest it into EVERY stat's floor (witness harvest). Null until found.
  let witness: TuningOutcome | null = null;
  // The witness's final stats BEFORE the clamp, captured at its leaf while `sum` is live:
  // the harvest adds spare mods to these, since a stat shown at 0 may be below zero.
  const witnessRaw = new Array(NUM_STATS).fill(0);
  // Long probes must still stream progress ticks — probe-completion granularity alone
  // can sit silent for a probe's whole fair share (seconds on hard pools).
  let lastTickAt = 0;
  const TICK_INTERVAL_MS = 250;
  // The one deadline check, shared by the walk (every 2048 nodes) and the leaf tuner's
  // directional search (its `onTick`): a probe whose budget expires inside a long leaf
  // is flagged `aborted` and counts as timed out — never as a disproof.
  const tick = (): void => {
    const now = performance.now();
    if (now > probeDeadline) {
      aborted = true;
      return;
    }
    if (onProbe && now - lastTickAt >= TICK_INTERVAL_MS) {
      lastTickAt = now;
      onProbe();
    }
  };
  // Per-leaf tuning feasibility probe — the same search the top-N uses, in feasible
  // (first-hit) mode, so the two can never drift apart again.
  const tuner = createTuningSearcher(frag, mods, tick);
  const search = (k: number, exoticCount: number): void => {
    if (aborted) return;
    if ((nodes++ & 2047) === 0) {
      tick();
      if (aborted) return;
    }
    if (k === NUM_SLOTS) {
      if (needExotic && exoticCount !== 1) return;
      for (let r = 0; r < reqs.length; r++) {
        if (setCounts[r] < reqs[r].count) return;
      }
      if (power && !power.feasible(NUM_SLOTS)) return;
      if (!canReachMin(NUM_SLOTS)) return;
      // A witness found after the deadline tripped mid-leaf is still a witness (a found
      // build is proof); a null after it is a timeout, not a disproof (`aborted` is set).
      const w = tuner(chosen, sum, probeMins, "feasible");
      if (w) {
        found = true;
        witness = w;
        for (let s = 0; s < NUM_STATS; s++) {
          witnessRaw[s] =
            sum[s] + frag[s] + w.tuningBonus[s] + w.modBonus[s] + w.artificeBonus[s];
        }
      }
      return;
    }
    if (!canReachMin(k)) return;
    if (!canReachSets(k, exoticCount)) return;
    if (needExotic && exoticCount + exoticSuffix[k] < 1) return;
    if (power && !power.feasible(k)) return;
    for (const p of probeSlots[k]) {
      if (found || aborted) return;
      // The one exotic child rule, shared with the top-N walk.
      const nextExotic = nextExoticCount(exoticCount, p, k, needExotic, exoticSuffix);
      if (nextExotic < 0) continue;
      for (let s = 0; s < NUM_STATS; s++) {
        sum[s] += p.stats[s];
        sumTuneUp[s] += p.tuneStatUpside[s];
      }
      if (p.artifice) chosenArt.n++;
      for (let r = 0; r < reqs.length; r++) {
        if (p.setHash === reqs[r].setHash) setCounts[r]++;
      }
      power?.push(p);
      chosen[k] = p;
      search(k + 1, nextExotic);
      power?.pop(p);
      for (let r = 0; r < reqs.length; r++) {
        if (p.setHash === reqs[r].setHash) setCounts[r]--;
      }
      if (p.artifice) chosenArt.n--;
      for (let s = 0; s < NUM_STATS; s++) {
        sum[s] -= p.stats[s];
        sumTuneUp[s] -= p.tuneStatUpside[s];
      }
    }
  };
  // Returns the build the probe found (a witness to harvest from), or null if none —
  // `found`/`aborted` still record feasibility vs. timeout for the probe loop.
  const feasible = (targetStat: number, deadline: number): TuningOutcome | null => {
    probeStat = targetStat;
    probeDeadline = deadline;
    aborted = false;
    found = false;
    witness = null;
    probeSlots = projectFor(probeMins);
    search(0, 0);
    return witness;
  };

  // For each stat, binary-search the highest value it can reach while the OTHER minimums
  // hold: `ceiling[t]` is the proven-achievable low side, `optimistic[t]` the suffix-bound
  // high side. Probes are scheduled ROUND-ROBIN — one probe per unsettled stat per pass —
  // and each probe is capped at a fair share of the remaining budget. A probe that finds
  // a build raises that stat's ceiling (trusted even if the clock then expired — a found
  // build is proof); a probe that proves infeasibility OR times out shrinks the optimistic
  // bound instead, so the ceiling stays a guaranteed-achievable lower bound. A timed-out
  // shrink is NOT a proof though, so it (like running out of budget with stats
  // unsettled) makes the result inexact — callers must never present inexact ceilings
  // as proven maxima. Fair shares are what keep one expensive impossibility proof from
  // starving every stat scheduled after it (previously sequential refinement reported
  // those stats' raw seeds as maxima).
  const globalDeadline = performance.now() + budgetMs;
  // `uppers[t]` is the PROVEN high side (suffix bound, then shrunk only by completed
  // infeasible probes); `optimistic[t]` is the working binary-search window (also shrunk
  // by timeouts). They start equal; a timeout pulls `optimistic` below `uppers`.
  const uppers = new Array(NUM_STATS).fill(0);
  const optimistic = new Array(NUM_STATS).fill(0);
  const stats: CeilingStats = { probes: 0, feasible: 0, disproven: 0, timedOut: 0, nodes: 0 };
  for (let t = 0; t < NUM_STATS; t++) {
    // suffixStat already charges each artifice piece's +3 (see computeSuffixBounds).
    const init = clamp(frag[t] + suffixStat[0][t] + maxModPoints);
    // With a proven upperSeed, narrow the proven high side to it — but never below the
    // seed's own achievable ceiling (defends against a too-low seed clamping a real
    // ceiling shut; the min(init, …) keeps a bogus-high seed from loosening the bound).
    uppers[t] =
      upperSeed !== undefined
        ? Math.max(ceiling[t], Math.min(init, upperSeed[t]))
        : init;
    optimistic[t] = uppers[t];
  }
  // Sweeps. One sweep is the round-robin search above, run until every working window
  // has closed. A timeout closes a window without proof, so a stat can drop out while
  // the budget is still largely unspent (the two-set fixture used 785 of 1200 ms and
  // reported Health 55 against a proven 86). With `reopen`, while time remains and the
  // last sweep proved something (a witness or a disproof — so the gaps or the number of
  // open stats changed), each stat still under its proven upper gets its window reset
  // to that upper and the next sweep shares what is left among the stats still open.
  // A sweep that only timed out would repeat itself, so it ends the search.
  for (;;) {
    let pending: number[] = [];
    for (let t = 0; t < NUM_STATS; t++) if (ceiling[t] < optimistic[t]) pending.push(t);
    let proved = false;
    while (pending.length) {
      const next: number[] = [];
      for (let i = 0; i < pending.length; i++) {
        const t = pending[i];
        // A witness harvest earlier this pass may have already lifted this stat's floor
        // to its optimistic bound — it's settled, so don't probe it (and don't re-queue
        // it or count it as a probe; a skip is not a probe). The share denominator
        // over-counts a skipped stat by one, which only makes later shares slightly
        // smaller (safe); the loop still terminates because `next` never re-adds a
        // settled stat.
        if (ceiling[t] >= optimistic[t]) continue;
        const now = performance.now();
        if (now >= globalDeadline) break;
        const share = (globalDeadline - now) / (pending.length - i + next.length);
        const mid = ceiling[t] + Math.ceil((optimistic[t] - ceiling[t]) / 2);
        probeMins[t] = mid;
        const w = feasible(t, Math.min(globalDeadline, now + share));
        probeMins[t] = min[t];
        onProbe?.();
        stats.probes++;
        if (w) {
          stats.feasible++;
          proved = true;
          ceiling[t] = mid;
          // Witness harvest: the probe replaced min[t] with `mid`, so the witness meets
          // probeMins = (min with position t set to mid). That is a superset of the
          // query's real minimums ONLY when mid >= min[t] — then the witness is a legal
          // build for THIS query and its final stats (plus spare mods dumped into any one
          // stat) are a valid achievable floor for EVERY stat's ceiling, letting a later
          // stat settle without a probe of its own (see the settled-skip guard above).
          // When mid < min[t] (a probe BELOW the user's own minimum, e.g. a stat whose
          // min is unsatisfiable so its ceiling is searched from 0) the witness may
          // violate min[t], so it is NOT a legal build and we must not harvest it into
          // the other stats. `exact` is untouched either way: harvest only lifts the
          // proven low side, never `optimistic`.
          if (mid >= min[t]) {
            raiseAchievableFloors(ceiling, witnessRaw, w.modsUsed, mods);
          }
          onProgress?.(ceiling.slice(0, NUM_STATS)); // stream each improvement for animation
        } else {
          if (aborted) {
            stats.timedOut++;
            // Unproven shrink: narrow only the working window, never the proven upper.
            optimistic[t] = mid - 1;
          } else {
            stats.disproven++;
            proved = true;
            // Proven infeasible: `mid−1` is a certified upper — shrink BOTH sides.
            uppers[t] = Math.min(uppers[t], mid - 1);
            optimistic[t] = mid - 1;
          }
        }
        if (ceiling[t] < optimistic[t]) next.push(t);
      }
      if (performance.now() >= globalDeadline) break; // budget spent — keep proven values
      pending = next;
    }
    if (!opts.reopen || !proved || performance.now() >= globalDeadline) break;
    let reopened = false;
    for (let t = 0; t < NUM_STATS; t++) {
      if (ceiling[t] < uppers[t]) {
        optimistic[t] = uppers[t];
        reopened = true;
      }
    }
    if (!reopened) break;
  }
  // Exactness is the equality of the proven pair: a stat is exact iff its achievable
  // ceiling has met its proven upper. Any gap (a timed-out or budget-starved window that
  // never closed provenly) makes the whole result inexact.
  let exact = !reconcileCeilingBounds(ceiling, uppers);
  for (let t = 0; t < NUM_STATS; t++) {
    if (ceiling[t] < uppers[t]) exact = false;
  }
  stats.nodes = nodes;
  return { ceilings: ceiling, uppers, exact, stats };
}

/**
 * The pool a feasibility probe walks. A probe only asks "does any build meet these
 * minimums", and that answer reads a piece through the stats in `mask` (those with a
 * positive probe minimum: a zero minimum is always met, mods only cover deficits, and
 * every prune — makeJointMinCheck, the subset masks, the tuner's joint check — charges
 * only stats that can be short), its tuning options as they move those stats, its
 * exotic flag (the ≤1 / require rule), its set when a requirement names that set, its
 * artifice +3, and its power when a range is set. Two pieces of a slot alike on all of
 * that are interchangeable for the probe: a completion with one is feasible iff it is
 * with the other. So each slot keeps the FIRST piece of every such class, in pool order.
 *
 * Results don't change, not even the witness: the walk visits the same nodes in the same
 * order minus subtrees rooted at a later twin of a sibling it already walked, and that
 * sibling found nothing (else the probe had stopped). The first witness is the same
 * real build, so the harvest is too. The suffix bounds stay those of the full pool:
 * on the stats in `mask` a class's pieces contribute identically.
 */
export function projectSlots(
  slots: InternalPiece[][],
  mask: number,
  reqSets: ReadonlySet<number>,
  keyPower: boolean,
): InternalPiece[][] {
  const stats: number[] = [];
  for (let s = 0; s < NUM_STATS; s++) if (mask & (1 << s)) stats.push(s);
  return slots.map((slot) => {
    const seen = new Set<string>();
    const kept: InternalPiece[] = [];
    for (const p of slot) {
      let key =
        (p.exotic ? "E" : "L") +
        (p.artifice ? "A" : "-") +
        (p.setHash !== undefined && reqSets.has(p.setHash) ? `S${p.setHash}` : "S-") +
        (keyPower ? `P${p.power ?? "?"}` : "") +
        "|";
      for (const s of stats) key += `${p.stats[s]},`;
      const opts = new Set<string>();
      for (const o of p.tuneOpts) {
        let v = "";
        for (const s of stats) v += `${o.vec[s]},`;
        opts.add(v);
      }
      key += "|" + [...opts].sort().join(";");
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push(p);
    }
    return kept;
  });
}

/**
 * `ceilings[t] <= uppers[t]` is an invariant, not a clamp: the low side only rises on a
 * witnessed build (arithmetic proof) and the upper only falls on a probe that ran to
 * completion infeasible. If they ever cross, one of the two "proofs" was wrong — the
 * 2026-09-21 review saw exactly that when an incomplete leaf tuner disproved feasible
 * probes while another stat's witness harvest raised the same stat's floor past them,
 * and the old `exact` check (only `ceiling < upper` ⇒ inexact) reported the reversed
 * pair as EXACT. So: outside production this throws (tests and dev must see the bug);
 * in production it logs, keeps the witnessed value (a real build beats a suspect
 * disproof), lifts the upper to meet it and returns true so the caller marks the result
 * inexact — never exact, never silently consistent.
 */
function reconcileCeilingBounds(ceilings: number[], uppers: number[]): boolean {
  let contradiction = false;
  for (let t = 0; t < NUM_STATS; t++) {
    if (ceilings[t] <= uppers[t]) continue;
    const msg = `ceiling invariant violated: stat ${t} achievable ${ceilings[t]} > proven upper ${uppers[t]}`;
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      throw new Error(msg);
    }
    console.error(msg);
    uppers[t] = ceilings[t];
    contradiction = true;
  }
  return contradiction;
}
