"use client";

import { useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  FloppyDiskIcon,
  GameController03Icon,
  Loading03Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { Manifest } from "@/lib/manifest/load";
import type { ActivitySet } from "@/lib/loadouts/activity-sets";
import type { SetCheck } from "@/lib/loadouts/set-check";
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

/** How many of a slot's differences are listed before "and N more". */
const SHOWN_DIFFERENCES = 4;

type CheckedSet = Extract<SetCheck, { ok: true }>;

/** A live check of the open set against the game (see checkActivitySet). */
interface CheckState {
  checking: boolean;
  result?: CheckedSet;
  error?: string;
}

/**
 * What running a set will do, slot by slot, before anything is overwritten. Opened from
 * Check, it re-reads the game first and lists what differs in each slot; opened from
 * Apply, it shows the page's last read until Check is pressed.
 */
function RunConfirmDialog({
  set,
  open,
  mode,
  loadouts,
  slotPlan,
  previewFresh,
  check,
  onCheck,
  onOpenChange,
  onConfirm,
}: {
  set: ActivitySet;
  open: boolean;
  mode: "apply" | "check";
  loadouts: readonly SavedLoadout[];
  /** Shared `planSetSlots` result for the open set, or null while slots aren't loaded. */
  slotPlan: readonly SetSlotPlan[] | null;
  previewFresh: boolean;
  check: CheckState;
  onCheck: () => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: (forceAll: boolean) => void;
}) {
  const [forceAll, setForceAll] = useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next) setForceAll(false);
    onOpenChange(next);
  };
  const checked = check.result;
  const plans = checked?.plans ?? slotPlan;
  const planByIndex = useMemo(() => (plans ? new Map(plans.map((p) => [p.index, p])) : null), [plans]);
  const className = CLASS_NAMES[set.classType] ?? "character";
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle>
            {mode === "check" ? `Check ${set.name} against the game` : `Apply ${set.name} to the game?`}
          </DialogTitle>
          <DialogDescription>
            {mode === "check"
              ? `Reads your ${className}'s in-game slots and gear from Bungie again, then compares each slot with its loadout.`
              : `Each loadout is equipped on your ${className} and saved over its in-game slot. Slots that already match are skipped and keep their saved weapons and fashion (checked again when you start); for updated slots, unset weapons are saved as whatever you have on. You'll end up wearing the last one.`}
          </DialogDescription>
        </DialogHeader>
        {/* Ten slots with their differences can outgrow the screen: the dialog stops at the
            screen's height and only this list gives way, scrolling, so the buttons stay. */}
        <ol className="d2-scroll flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain text-sm">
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
                  : checked
                    ? checked.trusted && plan
                      ? PREVIEW_BADGE[plan.kind]
                      : PREVIEW_BADGE.apply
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
            const differences =
              checked?.trusted && !forceAll && plan && plan.kind !== "blocked" ? plan.differences : [];
            const hidden = differences.length - SHOWN_DIFFERENCES;
            return (
              <li key={s.index} className="flex min-w-0 flex-col gap-0.5">
                <div className="flex min-w-0 items-baseline gap-3">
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
                </div>
                {differences.length > 0 && (
                  <ul className="text-muted-foreground ml-15 flex flex-col gap-0.5 text-xs leading-4">
                    {differences.slice(0, SHOWN_DIFFERENCES).map((d, i) => (
                      <li key={i} className="break-words">
                        {d}
                      </li>
                    ))}
                    {hidden > 0 && <li>and {hidden} more</li>}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
        <p aria-live="polite" className="text-muted-foreground text-xs leading-4 empty:hidden">
          {check.checking
            ? "Checking with Bungie…"
            : check.error
              ? <span className="text-warning">{check.error}</span>
              : checked && !checked.trusted
                ? "Bungie sent an older copy of your slots, so they couldn't be compared and every slot would be saved. Check again in a few seconds."
                : checked
                  ? "Checked against the game just now."
                  : null}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={forceAll} onCheckedChange={(v) => setForceAll(v === true)} />
          <span>Re-save all slots (don&apos;t skip matching ones)</span>
        </label>
        <DialogFooter>
          <Button variant="outline" className="gap-1.5 sm:mr-auto" onClick={onCheck} disabled={check.checking}>
            <HugeiconsIcon icon={RefreshIcon} className={cn(check.checking && "animate-spin")} aria-hidden />
            {checked || check.error ? "Check again" : "Check"}
          </Button>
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
  onCheck,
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
  /** Re-reads the game and plans every slot of `set` (see checkActivitySet). */
  onCheck: (set: ActivitySet) => Promise<SetCheck>;
}) {
  const [dialog, setDialog] = useState<"apply" | "check" | null>(null);
  const [check, setCheck] = useState<CheckState>({ checking: false });
  // Only the latest check lands; one from before the dialog closed is dropped.
  const checkRun = useRef(0);
  const runCheck = () => {
    const run = ++checkRun.current;
    setCheck((prev) => ({ ...prev, checking: true }));
    void onCheck(set).then(
      (result) => {
        if (run !== checkRun.current) return;
        setCheck(result.ok ? { checking: false, result } : { checking: false, error: result.error });
      },
      () => {
        if (run === checkRun.current) setCheck({ checking: false, error: "Couldn't check with Bungie" });
      },
    );
  };
  const closeDialog = () => {
    checkRun.current++;
    setDialog(null);
    setCheck({ checking: false });
  };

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
            onClick={() => setDialog("apply")}
            disabled={!status.canApply}
          >
            <HugeiconsIcon icon={GameController03Icon} aria-hidden />
            Apply in-game
          </Button>
          <Button
            variant="outline"
            className="w-full gap-1.5"
            onClick={() => {
              setDialog("check");
              runCheck();
            }}
            disabled={!status.canApply}
          >
            <HugeiconsIcon icon={RefreshIcon} aria-hidden />
            Check against the game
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
            open={dialog !== null}
            mode={dialog ?? "apply"}
            loadouts={loadouts}
            slotPlan={slotPlan}
            previewFresh={previewFresh}
            check={check}
            onCheck={runCheck}
            onOpenChange={(next) => !next && closeDialog()}
            onConfirm={(forceAll) => {
              closeDialog();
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
