"use client";

import { memo, useCallback, useMemo, type MouseEvent } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import {
  BUILD_LIST_WELL_CLASS,
  HeaderRule,
  StatsHeader,
} from "@/components/builder/build-results";
import {
  Glyph,
  ModList,
  MutedCell,
  RollCard,
  RollIdentity,
  RollThumb,
  StatName,
  TuningName,
} from "@/components/builder/roll-card";
import { FarmArmorButton } from "@/components/builder/farm-armor-button";
import { Button } from "@/components/ui/button";
import { TheorySummaryCard } from "@/components/builder/theory-summary-card";
import type { TheoryExoticDisplay } from "@/components/builder/use-theory-builds";
import type { ArmorPiece } from "@/lib/armory/normalize";
import { armorFromTheory } from "@/lib/farm-list/armor";
import { useArmorFarming, type ArmorFarming } from "@/lib/farm-list/use-armor-farming";
import type { ArmorSetInfo, SetSlotIcons } from "@/lib/armory/sets";
import {
  ARMOR_SLOTS,
  SLOT_LABELS,
  STAT_DISPLAY_ORDER,
  STAT_LABELS,
  STAT_ORDER,
  type StatIconMap,
} from "@/lib/armory/stats";
import { sortTheoryRecipes, type TheorySortState } from "@/lib/builder/sort-theory";
import type { TheoryPiece, TheoryRecipe } from "@/lib/optimizer/theory";
import { ownsEveryPiece } from "@/lib/optimizer/theory/owned";
import type { TheoryBuildState } from "@/lib/optimizer/use-theory-build";
import { nearestScrollPort } from "@/lib/scroll-port";
import { useEntrance } from "@/lib/use-entrance";
import { cn } from "@/lib/utils";

const NO_RECIPES: TheoryRecipe[] = [];

/**
 * One piece (one slot): archetype, with the owned item or the exotic, the slot and the
 * required set it's from beneath; then tertiary and tuned stat.
 */
function PieceLine({
  piece,
  owned,
  exotic,
  setName,
  plain,
  icons,
  classType,
  farming,
}: {
  piece: TheoryPiece;
  owned?: ArmorPiece;
  exotic: TheoryExoticDisplay | null;
  setName?: string;
  /** Just the roll: no detail line (no exotic or set picked, nothing owned seated). */
  plain: boolean;
  icons: StatIconMap;
  classType: number | null;
  farming: ArmorFarming | null;
}) {
  const exoticName = piece.exotic && !piece.owned ? exotic?.name : undefined;
  // Only a piece of a required set can go on the Farm list.
  const farmData = piece.owned || classType === null ? null : armorFromTheory(piece, { classType, setName });
  return (
    <>
      <RollIdentity
        thumb={
          <RollThumb
            owned={owned}
            exotic={piece.exotic && exotic ? exotic : undefined}
            primary={piece.primary}
            icons={icons}
          />
        }
        archetype={{ name: piece.archetype, primary: piece.primary, secondary: piece.secondary }}
        icons={icons}
      >
        {!plain && (
          <>
            {piece.owned && <span className="text-positive truncate">{owned?.name ?? "Owned"}</span>}
            {exoticName && <span className="truncate">{exoticName}</span>}
            <span className="text-muted-foreground shrink-0">{SLOT_LABELS[ARMOR_SLOTS[piece.slot]]}</span>
            {setName && <span className="text-muted-foreground truncate">{setName}</span>}
          </>
        )}
      </RollIdentity>
      <StatName stat={piece.tertiary} icons={icons} />
      {piece.tuning ? (
        <TuningName
          plus={piece.tuning.plus}
          minus={piece.tuning.minus}
          icons={icons}
          title={piece.exotic ? "An exotic's tuning is flexible: socket this +5 / −5" : undefined}
        />
      ) : (
        <MutedCell title="Any tuned stat works">Any</MutedCell>
      )}
      {farmData ? <FarmArmorButton compact farming={farming} data={farmData} /> : <span aria-hidden />}
    </>
  );
}

/** What a close build misses: "Short of Melee by 5". */
function ShortList({ short, icons }: { short: number[]; icons: StatIconMap }) {
  const missed = STAT_DISPLAY_ORDER.map((key) => STAT_ORDER.indexOf(key)).filter((s) => short[s] > 0);
  return (
    <span className="text-warning inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>Short of</span>
      {missed.map((s) => (
        <span key={s} className="inline-flex items-center gap-1 tabular-nums">
          <Glyph stat={s} icons={icons} decorative />
          {STAT_LABELS[STAT_ORDER[s]]} by {short[s]}
        </span>
      ))}
    </span>
  );
}

const TheoryRow = memo(function TheoryRow({
  recipe,
  exotic,
  setMap,
  pieceMap,
  statIcons,
  classType,
  farming,
  transfer,
  onTransfer,
}: {
  recipe: TheoryRecipe;
  exotic: TheoryExoticDisplay | null;
  setMap: Map<number, ArmorSetInfo>;
  pieceMap: Map<string, ArmorPiece>;
  statIcons: StatIconMap;
  classType: number | null;
  farming: ArmorFarming | null;
  /**
   * The card's Use in Builds button: none (a piece is left to farm), or shown and
   * "busy" while a newer search runs, since this card may not match the selections
   * the button would copy.
   */
  transfer: "ready" | "busy" | null;
  onTransfer: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  const farm = recipe.pieces.length - recipe.owned;
  // No exotic, set or owned piece: the card is just five rolls, in no particular slots.
  const plain = !recipe.pieces.some((p) => p.exotic || p.setHash !== undefined || p.owned);
  const misses = recipe.short ? <ShortList short={recipe.short} icons={statIcons} /> : null;
  return (
    <RollCard
      stats={<StatsHeader total={recipe.total} stats={recipe.stats} icons={statIcons} tint short={recipe.short} />}
      meta={
        plain ? misses : (
          <>
            {misses && (
              <>
                {misses}
                <HeaderRule />
              </>
            )}
            {recipe.owned > 0 && (
              <>
                <span className="text-positive inline-flex items-center gap-1">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} className="size-3.5 shrink-0" aria-hidden />
                  {recipe.owned} owned
                </span>
                <HeaderRule />
              </>
            )}
            <span className="text-muted-foreground">
              {farm === 0
                ? "Nothing to farm"
                : farm === recipe.pieces.length
                  ? `Farm all ${farm}`
                  : `Farm ${farm}: ${recipe.openSlots.map((s) => SLOT_LABELS[ARMOR_SLOTS[s]]).join(", ")}`}
            </span>
          </>
        )
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ModList mods={recipe.mods} icons={statIcons} />
          {transfer && (
            <Button
              variant="emphatic"
              disabled={transfer === "busy"}
              onClick={onTransfer}
              title="Open Builds with these stat targets, exotic, set bonuses and fragments"
            >
              Use in Builds
            </Button>
          )}
        </div>
      }
    >
      {recipe.pieces.map((piece) => (
        <PieceLine
          key={piece.slot}
          piece={piece}
          owned={piece.owned ? pieceMap.get(piece.owned.instanceId) : undefined}
          exotic={exotic}
          setName={piece.setHash !== undefined ? setMap.get(piece.setHash)?.name : undefined}
          plain={plain}
          icons={statIcons}
          classType={classType}
          farming={farming}
        />
      ))}
    </RollCard>
  );
});

export function TheoryResults({
  state,
  empty,
  exotic,
  setMap,
  getSlotIcons,
  pieceMap,
  statIcons,
  sort,
  classType,
  onUseInBuilds,
}: {
  state: TheoryBuildState;
  /** No target, exotic or set bonus picked yet: prompt for one instead of listing rolls. */
  empty: boolean;
  exotic: TheoryExoticDisplay | null;
  setMap: Map<number, ArmorSetInfo>;
  getSlotIcons: (setHash: number) => SetSlotIcons;
  pieceMap: Map<string, ArmorPiece>;
  statIcons: StatIconMap;
  sort: TheorySortState;
  classType: number | null;
  /** Copy Theoretical's selections into Builds: the button on fully owned cards (ownsEveryPiece). */
  onUseInBuilds: () => void;
}) {
  const farming = useArmorFarming();
  // Builds opens at its top, not wherever the card sat in this list.
  const transferToBuilds = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const port = nearestScrollPort(e.currentTarget);
      onUseInBuilds();
      port.scrollTo({ top: 0 });
    },
    [onUseInBuilds],
  );
  const recipes = state.result?.recipes ?? NO_RECIPES;
  const close = state.result?.close ?? NO_RECIPES;
  const sorted = useMemo(() => sortTheoryRecipes(recipes, sort), [recipes, sort]);
  // New results cascade in; a re-sort only reorders (see useEntrance).
  const entering = useEntrance(recipes);
  const row = (recipe: TheoryRecipe) => (
    <TheoryRow
      key={recipe.key}
      recipe={recipe}
      exotic={exotic}
      setMap={setMap}
      pieceMap={pieceMap}
      statIcons={statIcons}
      classType={classType}
      farming={farming}
      transfer={ownsEveryPiece(recipe) ? (state.running ? "busy" : "ready") : null}
      onTransfer={transferToBuilds}
    />
  );
  // Builds that just miss, listed under the ones that make it (or in their place).
  const closeSection = close.length > 0 && (
    <div className="space-y-3 pt-2">
      <div className="space-y-1">
        <h3 className="d2-label">Close builds</h3>
        <p className="text-muted-foreground text-xs">
          These miss your targets by a few points. Ease the stat they&apos;re short of to make
          them work.
        </p>
      </div>
      <div className={BUILD_LIST_WELL_CLASS}>{close.map(row)}</div>
    </div>
  );

  const prompt = (
    <p className="text-muted-foreground text-sm">
      Set a stat target, an exotic or a set bonus to see which Tier 5 rolls to farm.
    </p>
  );
  if (empty) return prompt;
  if (state.failed) {
    return (
      <p className="text-muted-foreground text-sm">
        Theoretical Builds hit an error. Change a target to try again.
      </p>
    );
  }
  if (!state.result) {
    return state.running ? null : prompt;
  }
  if (state.result.setsDontFit) {
    return (
      <p className="text-muted-foreground text-sm">
        Those set bonuses need more pieces than a build has{exotic ? " (the exotic takes a slot)" : ""}.
        Drop one to see builds.
      </p>
    );
  }
  // A missing exotic bonus can be why nothing (or little) makes it: say so either way.
  const bonusNote = exotic && !exotic.bonusKnown && (
    <p className="text-muted-foreground text-xs">
      {`You don't own a Tier 5 ${exotic.name}, so its exotic stat bonus isn't counted.`}
    </p>
  );
  if (recipes.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-muted-foreground text-sm">
          No five Tier 5 pieces reach these targets, even with perfect rolls. Ease a target
          or add major mods.
        </p>
        {bonusNote}
        <TheorySummaryCard recipes={close} closeOnly setMap={setMap} getSlotIcons={getSlotIcons} icons={statIcons} />
        {closeSection}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {bonusNote}
      <TheorySummaryCard recipes={recipes} closeOnly={false} setMap={setMap} getSlotIcons={getSlotIcons} icons={statIcons} />
      <div className={cn(BUILD_LIST_WELL_CLASS, entering && "d2-stagger")}>
        {sorted.map(row)}
      </div>
      {closeSection}
    </div>
  );
}
