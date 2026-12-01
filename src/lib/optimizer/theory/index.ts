/**
 * Theoretical builds: the five Tier-5 rolls (archetype, tertiary, tuned stat) that reach
 * the stat targets with the chosen exotic, set bonuses, mods and fragments — no owned
 * armor needed.
 *
 * Every masterworked Tier-5 piece is 30 / 25 / 20 / 5 / 5 / 5, so all stat values move in
 * steps of 5 and the whole search works in those units. A build's armor is then just its
 * summed roll vector; there are ~600k distinct sums of five rolls (12 archetypes × 4
 * tertiaries), built once per archetype list + owned inventory + exotic and cached
 * (space.ts). Per query, each sum is checked in closed form (feasibility.ts): mods are
 * placed greedily, and what's still short has to come from directional tunings — at most
 * one per piece, each moving one unit from a stat with room to spare.
 *
 * The exotic is one of the five rolls, held to its slot (an exotic class item to the
 * rolls its Spirits allow); its def-level stat bonus is a constant like the fragments,
 * and its tuning is flexible, so it takes a tuning without narrowing a drop. Set bonuses
 * are perks, not stats: any roll can come from any set, so a set requirement only says
 * which pieces must come from it — which matters for the owned pieces a build can use.
 *
 * Spare points are where builds differ, so each stat gets its own builds that max it
 * (the list's stat sort brings up the one the player wants), plus builds that need the
 * fewest tuned pieces (easiest to farm). Owned pieces with the exact roll fill their slot
 * (recipe.ts).
 *
 * Pure — no DOM/React deps, so it runs in a Web Worker and in Node tests.
 */
import {
  clampStat,
  unitsToGain,
  FREE,
  MAX_TUNINGS,
  NUM_SLOTS,
  NUM_STATS,
  STAT_CAP,
  UNIT,
} from "./feasibility";
import { recipeBuilder, type Candidate } from "./recipe";
import type { TheorySpace } from "./space";
import type { TheoryInput, TheoryRecipe, TheoryResult } from "./types";

export { buildTheorySpace, type TheorySpace } from "./space";
export type * from "./types";

/** Builds kept per (focus, owned-count bound) while scanning. */
const KEEP_PER_LEVEL = 4;
/** Builds listed per focus (each stat, and fewest tuned pieces). */
const KEEP_PER_FOCUS = 6;
/**
 * Below this many builds the list is filled out: first with other archetype mixes that
 * land on the same stats, then (separately) with close builds that just miss.
 */
const FEW_BUILDS = 12;
/** Archetype mixes built per pick: the best, and alternates for a short list. */
const ALTERNATE_WAYS = 4;
/** A close build misses the targets by at most this many units (5 points each). */
const CLOSE_UNITS = 4;
/** Close builds kept while scanning, and listed. */
const CLOSE_KEEP = 24;
const CLOSE_SHOWN = 6;

/** Insert into a list kept sorted by `better` (best first), at most `cap` long. */
function insertBounded<T>(list: T[], item: T, cap: number, better: (a: T, b: T) => boolean) {
  if (list.length === cap && !better(item, list[cap - 1])) return;
  let at = list.length;
  while (at > 0 && better(item, list[at - 1])) at--;
  list.splice(at, 0, item);
  if (list.length > cap) list.pop();
}

export function solveTheory(input: TheoryInput, space: TheorySpace): TheoryResult {
  // The scan below runs ~600k sums × 6 stats: read shared constants once as locals.
  const N = NUM_STATS;
  const U = UNIT;
  const free = FREE;
  const clamp = clampStat;
  const cap = STAT_CAP;
  const { major, minor } = input.mods;
  // Fragments and the exotic's bonus are the same for every build.
  const constant = input.fragmentBonus.map((v, s) => v + (input.exotic?.intrinsic[s] ?? 0));
  const c = unitsToGain(input.minimums, constant);
  const g = new Int32Array(NUM_STATS);
  const ceilings = new Array(NUM_STATS).fill(0);
  const maxGain = 2 * major + minor + MAX_TUNINGS;
  const legendaries = NUM_SLOTS - (input.exotic ? 1 : 0);
  const setsDontFit = input.sets.reduce((n, s) => n + s.count, 0) > legendaries;
  // No build can exist, so there's nothing to scan.
  if (setsDontFit) return { recipes: [], ceilings, setsDontFit, close: [] };
  const { units, ownedBound } = space;

  // Per focus (6 stats, then "flexible") and owned-count bound, the best few sums.
  const FOCI = NUM_STATS + 1;
  const kept: Candidate[][][] = Array.from({ length: FOCI }, () =>
    Array.from({ length: NUM_SLOTS + 1 }, () => []),
  );
  const better = (a: Candidate, b: Candidate) =>
    a.value !== b.value
      ? a.value > b.value
      : a.tunings !== b.tunings
        ? a.tunings < b.tunings
        : a.spread > b.spread;
  // Close misses, fewest units short first (then most owned, least lost to the clamp).
  const close: Candidate[] = [];
  const closer = (a: Candidate, b: Candidate) =>
    a.value !== b.value
      ? a.value > b.value
      : ownedBound[a.index] !== ownedBound[b.index]
        ? ownedBound[a.index] > ownedBound[b.index]
        : a.spread > b.spread;

  const modCap = 2 * major + minor;
  const maxT = MAX_TUNINGS;

  for (let i = 0; i < space.count; i++) {
    const base = i * N;
    let spread = 0;
    let totNeed = 0;
    let totPairs = 0;
    let totOdd = 0;
    let totSum = 0;
    let freeCount = 0;
    for (let s = 0; s < N; s++) {
      const u = units[base + s];
      const cs = c[s];
      const gs = cs <= free ? free : cs - u;
      g[s] = gs;
      spread += clamp(constant[s] + U * u);
      if (gs <= free) {
        freeCount++;
      } else {
        totSum += gs;
        if (gs > 0) {
          totNeed += gs;
          totPairs += gs >> 1;
          totOdd += gs & 1;
        }
      }
    }
    // ≥ 0: tunings to reach every target; < 0: −(units short).
    const allShort = Math.max(
      0,
      major <= totPairs
        ? totNeed - modCap
        : totOdd - Math.min(major - totPairs, totOdd) - minor,
    );
    const allRoom = freeCount > 0 ? Infinity : Math.max(0, allShort - (totSum - modCap));
    const allMiss = allShort - Math.min(allShort, maxT, allRoom);
    const allTunings = allMiss > 0 ? -allMiss : allShort;
    const owned = ownedBound[i];
    if (allTunings < 0 && allTunings >= -CLOSE_UNITS) {
      if (
        close.length < CLOSE_KEEP ||
        allTunings > close[CLOSE_KEEP - 1].value ||
        (allTunings === close[CLOSE_KEEP - 1].value &&
          (owned > ownedBound[close[CLOSE_KEEP - 1].index] ||
            (owned === ownedBound[close[CLOSE_KEEP - 1].index] &&
              spread > close[CLOSE_KEEP - 1].spread)))
      ) {
        insertBounded(
          close,
          { index: i, focus: "close", gain: 0, value: allTunings, tunings: 0, spread },
          CLOSE_KEEP,
          closer,
        );
      }
    }
    if (allTunings >= 0) {
      const flexList = kept[N][owned];
      const flexVal = -allTunings;
      if (
        flexList.length < KEEP_PER_LEVEL ||
        flexVal > flexList[KEEP_PER_LEVEL - 1].value ||
        (flexVal === flexList[KEEP_PER_LEVEL - 1].value &&
          spread > flexList[KEEP_PER_LEVEL - 1].spread)
      ) {
        insertBounded(
          flexList,
          { index: i, focus: "flexible", gain: 0, value: flexVal, tunings: allTunings, spread },
          KEEP_PER_LEVEL,
          better,
        );
      }
    }
    for (let f = 0; f < N; f++) {
      // Closed-form maximum net gain `lo` for stat f (in units) that keeps the other five
      // stats reachable — exact equivalent of binary-searching tuningsNeeded(g, major, minor).
      const own = g[f];
      const ownFree = own <= free;
      const oFree = freeCount > (ownFree ? 1 : 0);
      const oSum = ownFree ? totSum : totSum - own;
      const oNeed = own > 0 ? totNeed - own : totNeed;
      const oPairs = own > 0 ? totPairs - (own >> 1) : totPairs;
      const oOdd = own > 0 ? totOdd - (own & 1) : totOdd;

      // Shortfall of the other 5 stats alone (when f takes gain ≤ 0).
      const oShort = Math.max(
        0,
        major <= oPairs
          ? oNeed - modCap
          : oOdd - Math.min(major - oPairs, oOdd) - minor,
      );
      if (oShort > maxT) continue;

      const x = constant[f] + U * units[base + f];
      const loMin = Math.floor(-x / U) - 1;

      // Largest u ≥ 0 keeping total short ≤ maxT (piecewise linear at u = 2*(major - oPairs)).
      const uShort5 =
        oPairs >= major || oOdd - minor <= maxT
          ? modCap + maxT - oNeed
          : 2 * (major + minor + maxT - oPairs - oOdd);

      let bestU: number;
      if (oFree) {
        bestU = uShort5;
      } else {
        // When no other stat is free, positive tunings require oSum + u ≤ modCap.
        const uWithRoom = Math.min(uShort5, modCap - oSum);
        if (oShort === 0) {
          // Zero tunings needs no room: check the largest u with short(u) === 0.
          const uShort0 =
            oPairs >= major || oOdd <= minor
              ? modCap - oNeed
              : 2 * (major + minor - oPairs - oOdd);
          bestU = uShort0 > uWithRoom ? uShort0 : uWithRoom;
        } else {
          bestU = uWithRoom;
        }
      }

      let hi = Math.min(Math.ceil((cap - x) / U), maxGain);
      let lo: number;
      if (allTunings >= 0 && !ownFree) {
        if (hi < own) hi = own;
        lo = bestU < hi ? bestU : hi;
        if (lo < own) lo = own;
      } else {
        if (bestU < loMin) continue;
        lo = bestU < hi ? bestU : hi;
        if (lo < loMin) lo = loMin;
      }

      const value = clamp(x + U * lo);
      if (value > ceilings[f]) ceilings[f] = value;
      // A build kept for this focus must meet every target, f's own included.
      if (allTunings >= 0) {
        const list = kept[f][owned];
        // Cheap pre-check before computing exact tunings / allocating Candidate.
        if (list.length === KEEP_PER_LEVEL && value < list[KEEP_PER_LEVEL - 1].value) continue;
        let tunings: number;
        if (lo <= 0) {
          tunings = oShort;
        } else {
          const p = oPairs + (lo >> 1);
          const od = oOdd + (lo & 1);
          tunings = Math.max(
            0,
            major <= p ? oNeed + lo - modCap : od - Math.min(major - p, od) - minor,
          );
        }
        insertBounded(
          list,
          { index: i, focus: f, gain: lo, value, tunings, spread },
          KEEP_PER_LEVEL,
          better,
        );
      }
    }
  }

  const build = recipeBuilder({ input, space, c, constant });
  // Per focus, every kept sum is built (best mix plus alternates), then ranked on the
  // owned pieces its build actually seats — the scan's count is only a bound. Walking
  // from most owned down, a build is kept only if it beats every build with more owned:
  // owning more is worth a lower value, not the reverse.
  const alternates: TheoryRecipe[] = [];
  // By key, so a build another focus already listed isn't listed twice.
  const byKey = new Map<string, TheoryRecipe>();
  for (let f = 0; f < FOCI; f++) {
    const built = kept[f]
      .flat()
      .flatMap((p) => {
        const recipes = build(p, ALTERNATE_WAYS);
        return recipes.length ? [{ p, recipes }] : [];
      })
      .sort(
        (a, b) =>
          b.recipes[0].owned - a.recipes[0].owned ||
          (better(a.p, b.p) ? -1 : better(b.p, a.p) ? 1 : 0),
      );
    let bestAbove = -Infinity;
    let groupOwned = Infinity;
    let groupBest = -Infinity;
    let n = 0;
    for (const { p, recipes } of built) {
      if (n >= KEEP_PER_FOCUS) break;
      if (recipes[0].owned !== groupOwned) {
        bestAbove = Math.max(bestAbove, groupBest);
        groupOwned = recipes[0].owned;
        groupBest = -Infinity;
      }
      groupBest = Math.max(groupBest, p.value);
      if (p.value <= bestAbove || byKey.has(recipes[0].key)) continue;
      byKey.set(recipes[0].key, recipes[0]);
      alternates.push(...recipes.slice(1));
      n++;
    }
  }
  // A short list: the same stats from other archetype mixes, best of each build first.
  for (const recipe of alternates) {
    if (byKey.size >= FEW_BUILDS) break;
    if (!byKey.has(recipe.key)) byKey.set(recipe.key, recipe);
  }
  const recipes = [...byKey.values()].sort(
    (a, b) => b.owned - a.owned || a.tuned - b.tuned || b.total - a.total,
  );

  // Still short: the builds that come closest without making it.
  const closeRecipes: TheoryRecipe[] = [];
  if (recipes.length < FEW_BUILDS) {
    const seen = new Set<string>();
    for (const p of close) {
      if (closeRecipes.length >= CLOSE_SHOWN) break;
      const [recipe] = build(p, 1);
      if (!recipe || seen.has(recipe.key)) continue;
      seen.add(recipe.key);
      closeRecipes.push(recipe);
    }
  }
  return { recipes, ceilings, setsDontFit, close: closeRecipes };
}
