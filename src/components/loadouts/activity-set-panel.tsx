"use client";

import { useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  FloppyDiskIcon,
  GameController03Icon,
  Loading03Icon,
} from "@hugeicons/core-free-icons";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "@/lib/loadouts/activity-sets";
import type { SetFooterStatus } from "@/lib/loadouts/set-draft";
import type { SetSlotPlan, SlotMatchKind } from "@/lib/loadouts/slot-match";
import { loadoutSubclass } from "@/lib/loadouts/subclass";
import type { SavedLoadout } from "@/lib/loadouts/types";
import { ArmorThumb } from "@/components/armor-thumb";
import { MoveGearButton } from "@/components/loadouts/move-gear-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, SearchClearButton } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A saved loadout's icon in the picker: its subclass, else its exotic armor. */
function loadoutIcon(saved: SavedLoadout, manifest: Manifest): string | undefined {
  const hash = loadoutSubclass(saved.loadout)?.hash ?? saved.loadout.parameters.exoticArmorHash;
  return manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties.icon;
}

/** Search box over a list of saved loadouts; choosing one calls `onPick`. */
export function LoadoutPickList({
  options,
  manifest,
  selectedId,
  listLabel,
  onPick,
}: {
  options: readonly SavedLoadout[];
  manifest: Manifest;
  selectedId?: string;
  listLabel: string;
  onPick: (saved: SavedLoadout) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((l) => l.loadout.name.toLowerCase().includes(q)) : options;
  }, [options, query]);

  return (
    <>
      <div className="relative">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your loadouts"
          aria-label="Search your loadouts"
          autoFocus
          className="pr-8"
        />
        {query.length > 0 && <SearchClearButton onClick={() => setQuery("")} />}
      </div>
      <div
        role="listbox"
        aria-label={listLabel}
        className="d2-scroll flex max-h-80 flex-col overflow-y-auto overscroll-contain"
      >
        {shown.map((saved) => {
          const selected = saved.id === selectedId;
          return (
            <button
              key={saved.id}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => onPick(saved)}
              className={cn(
                "hover:bg-foreground/6 focus-visible:bg-foreground/6 flex min-w-0 shrink-0 cursor-pointer items-center gap-2 p-1 text-left outline-none",
                selected && "bg-foreground/10",
              )}
            >
              <ArmorThumb icon={loadoutIcon(saved, manifest)} size={32} />
              <span className="min-w-0 flex-1 truncate text-sm leading-5">
                {saved.loadout.name}
              </span>
            </button>
          );
        })}
        {shown.length === 0 && (
          <p className="text-muted-foreground p-2 text-xs">
            {query ? "No loadouts match." : "No saved loadouts for this class yet."}
          </p>
        )}
      </div>
    </>
  );
}

const PREVIEW_BADGE: Record<SlotMatchKind, { text: string; className: string }> = {
  exact: { text: "Matches", className: "text-positive" },
  "relabel-only": { text: "Relabel", className: "text-muted-foreground" },
  apply: { text: "Update", className: "text-muted-foreground" },
};

/** What running a set will do, slot by slot, before anything is overwritten. */
function RunConfirmDialog({
  set,
  open,
  loadouts,
  slotPlan,
  previewFresh,
  onOpenChange,
  onConfirm,
}: {
  set: ActivitySet;
  open: boolean;
  loadouts: readonly SavedLoadout[];
  /** Shared `planSetSlots` result for the open set, or null while slots aren't loaded. */
  slotPlan: readonly SetSlotPlan[] | null;
  previewFresh: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (forceAll: boolean) => void;
}) {
  const [forceAll, setForceAll] = useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next) setForceAll(false);
    onOpenChange(next);
  };
  const planByIndex = useMemo(
    () => (slotPlan ? new Map(slotPlan.map((p) => [p.index, p])) : null),
    [slotPlan],
  );
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle>Apply {set.name} to the game?</DialogTitle>
          <DialogDescription>
            Each loadout is equipped on your {CLASS_NAMES[set.classType] ?? "character"} and
            saved over its in-game slot. Slots that already match are skipped and keep their
            saved weapons and fashion (re-checked live when you start); for updated slots,
            unset weapons are saved as whatever you have on. You&apos;ll end up wearing the
            last one.
          </DialogDescription>
        </DialogHeader>
        <ol className="flex flex-col gap-1.5 text-sm">
          {set.slots.map((s) => {
            const saved = loadouts.find((l) => l.id === s.loadoutId);
            const plan = planByIndex?.get(s.index);
            const blocked = plan?.kind === "blocked";
            const badge = blocked
              ? { text: "Skipped", className: "text-warning" }
              : !saved
                ? undefined
                : forceAll
                  ? { text: "Re-save", className: "text-muted-foreground" }
                  : plan && previewFresh
                    ? PREVIEW_BADGE[plan.kind]
                    : undefined;
            const title = blocked
              ? plan.name
                ? `${plan.name} (${plan.reason})`
                : plan.reason
              : saved
                ? saved.loadout.name
                : "Deleted loadout (skipped)";
            return (
              <li key={s.index} className="flex min-w-0 items-baseline gap-3">
                <span className="d2-label w-12 shrink-0 text-[10px]">Slot {s.index + 1}</span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    (blocked || !saved) && "text-warning",
                  )}
                >
                  {title}
                </span>
                {badge && (
                  <span className={cn("shrink-0 text-xs", badge.className)}>{badge.text}</span>
                )}
              </li>
            );
          })}
        </ol>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={forceAll} onCheckedChange={(v) => setForceAll(v === true)} />
          <span>Re-save all slots (don&apos;t skip matching ones)</span>
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              const force = forceAll;
              setForceAll(false);
              onConfirm(force);
            }}
          >
            Apply in-game
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The bottom of an open set's card: what to do next and where it stands. Saving keeps the
 * set here and changes nothing in the game; applying does that (see runActivitySet), after
 * a confirmation.
 */
export function ActivitySetFooter({
  set,
  loadouts,
  slotPlan,
  previewFresh,
  status,
  saveAttention,
  onSaveAttentionEnd,
  onSave,
  onDiscard,
  onRun,
  onStop,
  onMoveGear,
}: {
  /** The working copy; its name may still be blank. */
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  slotPlan: readonly SetSlotPlan[] | null;
  previewFresh: boolean;
  status: SetFooterStatus;
  /** Above 0 pulses Save, pointing out what's unsaved; a new value replays it. */
  saveAttention: number;
  onSaveAttentionEnd: () => void;
  onSave: () => void;
  onDiscard: () => void;
  onRun: (set: ActivitySet, forceAll: boolean) => void;
  onStop: () => void;
  onMoveGear: (set: ActivitySet) => void;
}) {
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      {status.kind === "running" && (
        <Button variant="outline" className="w-full gap-1.5" onClick={onStop} disabled={status.stopping}>
          <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
          Stop
        </Button>
      )}
      {status.kind === "unsaved" && (
        <div className="flex gap-2">
          <Button variant="outline" onClick={onDiscard} disabled={status.saving}>
            Discard
          </Button>
          <span className="relative flex min-w-0 flex-1">
            <Button variant="emphatic" className="w-full gap-1.5" onClick={onSave} disabled={!status.canSave}>
              <HugeiconsIcon
                icon={status.saving ? Loading03Icon : FloppyDiskIcon}
                className={cn(status.saving && "animate-spin")}
                aria-hidden
              />
              {status.isNew ? "Save set" : "Save changes"}
            </Button>
            {saveAttention > 0 && (
              <span
                key={saveAttention}
                aria-hidden
                className="d2-attention pointer-events-none absolute -inset-px z-10"
                onAnimationEnd={onSaveAttentionEnd}
              />
            )}
          </span>
        </div>
      )}
      {status.kind === "saved" && (
        <>
          <Button
            variant="emphatic"
            className="w-full gap-1.5"
            onClick={() => setConfirming(true)}
            disabled={!status.canApply}
          >
            <HugeiconsIcon icon={GameController03Icon} aria-hidden />
            Apply in-game
          </Button>
          <MoveGearButton
            target={{ kind: "set", setId: set.id }}
            classType={set.classType}
            className="w-full gap-1.5"
            onClick={() => onMoveGear(set)}
            disabled={!status.canApply}
          />
          <RunConfirmDialog
            set={set}
            open={confirming}
            loadouts={loadouts}
            slotPlan={slotPlan}
            previewFresh={previewFresh}
            onOpenChange={setConfirming}
            onConfirm={(forceAll) => {
              setConfirming(false);
              onRun(set, forceAll);
            }}
          />
        </>
      )}
      <div aria-live="polite" className="text-muted-foreground text-sm leading-5 tabular-nums empty:hidden">
        {status.kind === "running"
          ? status.stopping
            ? `Stopping after ${status.position} of ${status.total}`
            : `Applying ${status.position} of ${status.total}`
          : status.kind === "unsaved"
            ? status.message
            : null}
      </div>
    </div>
  );
}
