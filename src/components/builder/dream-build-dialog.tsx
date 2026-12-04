"use client";

import { memo, useCallback, useMemo, useState } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { ArrowDown02Icon, ArrowUp02Icon } from "@hugeicons/core-free-icons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { StatTargetRow } from "@/components/builder/stat-target-row";
import { DreamComparison } from "@/components/builder/dream-results";
import type { ArmorPiece } from "@/lib/armory/normalize";
import {
  STAT_DISPLAY_ORDER,
  STAT_ORDER,
  type StatIconMap,
} from "@/lib/armory/stats";
import type { DreamInput } from "@/lib/optimizer/dream";
import type { OptimizerLoadout } from "@/lib/optimizer/types";
import { useDreamBuild } from "@/lib/optimizer/use-dream-build";

export interface DreamBuildDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the open/close animation finishes. */
  onOpenChangeComplete?: (open: boolean) => void;
  /** The build to dream on; kept while the modal animates closed. */
  build: OptimizerLoadout | null;
  /** The dream query for a build at a set of targets (other builder settings carried over). */
  makeInput: (build: OptimizerLoadout, targets: number[]) => DreamInput | null;
  pieceMap: Map<string, ArmorPiece>;
  statIcons: StatIconMap;
  /** Set names by hash, for replacements that must come from a required set. */
  setNames: ReadonlyMap<number, string>;
  /** The class being built for, so a replacement can go on the Farm list. */
  classType: number | null;
}

/**
 * Dream build for one build: its stats on the left to push around, its current pieces
 * and the pieces it could swap in on the right. The targets start at the build's own
 * stats each time the modal opens.
 */
export const DreamBuildDialog = memo(function DreamBuildDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  build,
  ...rest
}: DreamBuildDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogContent className="flex h-[min(88vh,54rem)] flex-col gap-4 p-5 sm:max-w-7xl">
        {/* Mounted only while the popup is, so each open starts from the build's stats. */}
        {build && <DreamBuildBody key={build.pieceIds.join("|")} build={build} {...rest} />}
      </DialogContent>
    </Dialog>
  );
});

function DreamBuildBody({
  build,
  makeInput,
  pieceMap,
  statIcons,
  setNames,
  classType,
}: Omit<DreamBuildDialogProps, "open" | "onOpenChange" | "onOpenChangeComplete" | "build"> & {
  build: OptimizerLoadout;
}) {
  const [targets, setTargets] = useState(build.stats);
  // The builder's settings as of opening: the modal blocks editing them, so the only
  // thing that could change `makeInput` meanwhile is a background refetch — which must
  // not restart a long search over the same build.
  const [makeInputAtOpen] = useState(() => makeInput);
  const input = useMemo(
    () => makeInputAtOpen(build, targets),
    [makeInputAtOpen, build, targets],
  );
  const state = useDreamBuild(input);

  const setTarget = useCallback(
    (i: number, value: number) =>
      setTargets((prev) => prev.map((v, idx) => (idx === i ? value : v))),
    [],
  );
  const changed = targets.some((v, i) => v !== build.stats[i]);
  const exoticIcon = build.pieceIds
    .map((id) => pieceMap.get(id))
    .find((p) => p?.isExotic)?.icon;

  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle>Dream build</DialogTitle>
      </DialogHeader>
      {/* Below md everything under the title scrolls as one, so the how-to cards don't pin a
          third of a phone screen; -mx-2/px-2 leaves room for the sliders' end ticks. */}
      <div className="d2-scroll -mx-2 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 md:overflow-hidden">
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DreamStep
            step={1}
            icon={ArrowDown02Icon}
            title="Lower the stats you don't care about"
            body="Every point you give up frees room for the stats you do want."
          />
          <DreamStep
            step={2}
            icon={ArrowUp02Icon}
            title="Raise the stats you want"
            body="We'll find which pieces of this build to replace, and with what, to get there."
          />
        </ol>
        <div className="grid grid-cols-1 gap-6 md:min-h-0 md:flex-1 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] md:overflow-hidden">
          <section className="border-foreground/8 flex flex-col gap-4 md:overflow-y-auto md:border-r md:pr-6">
            <div className="flex min-h-5 items-center justify-between">
              <span className="d2-label">Stat targets</span>
              {changed && (
                <Button
                  variant="link"
                  onClick={() => setTargets(build.stats)}
                  className="text-muted-foreground hover:text-foreground h-auto p-0 text-xs font-normal"
                >
                  Reset
                </Button>
              )}
            </div>
            <div className="space-y-7">
              {STAT_DISPLAY_ORDER.map((key) => {
                const i = STAT_ORDER.indexOf(key);
                return (
                  <StatTargetRow
                    key={key}
                    statKey={key}
                    index={i}
                    icon={statIcons[key]}
                    value={targets[i]}
                    onChange={setTarget}
                    stepper
                  />
                );
              })}
            </div>
          </section>
          <section className="d2-scroll flex min-h-0 flex-col gap-6 md:overflow-y-auto md:pr-2">
            {input ? (
              <DreamComparison
                build={build}
                state={state}
                pieceMap={pieceMap}
                statIcons={statIcons}
                exoticIcon={exoticIcon}
                setNames={setNames}
                classType={classType}
              />
            ) : (
              <p className="text-muted-foreground text-sm">
                Some of this build&apos;s pieces are no longer in the search (a setting
                changed or your gear refreshed). Close this and pick a build from the
                current list.
              </p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

/** One numbered how-to card above the dream build's sliders. */
function DreamStep({
  step,
  icon,
  title,
  body,
}: {
  step: number;
  icon: IconSvgElement;
  title: string;
  body: string;
}) {
  return (
    <li className="d2-card-frame flex items-start gap-3 p-4 [--card-radius:14px]">
      <span className="bg-foreground/8 normal:rounded-lg flex size-8 shrink-0 items-center justify-center">
        <HugeiconsIcon icon={icon} className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="d2-label">Step {step}</span>
        <span className="text-sm font-medium">{title}</span>
        <span className="text-muted-foreground text-xs">{body}</span>
      </div>
    </li>
  );
}
