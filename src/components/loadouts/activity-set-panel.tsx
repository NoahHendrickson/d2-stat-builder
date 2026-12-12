"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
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
import {
  setCheckView,
  type SetCheck,
  type SetCheckState,
  type SetCheckView,
} from "@/lib/loadouts/set-check";
import type { SetFooterStatus } from "@/lib/loadouts/set-draft";
import type { SlotDifference, SlotMatchKind } from "@/lib/loadouts/slot-match";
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

/** One line of what differs in a slot, for the Apply dialog. */
export function describeDifference(d: SlotDifference, manifest: Manifest): string {
  const plugName = (hash: number) =>
    manifest.def("DestinyInventoryItemDefinition", hash)?.displayProperties?.name ?? `#${hash}`;
  const itemName = (item: string) => (item === "subclass" ? "Subclass" : item === "artifact" ? "Artifact" : item);
  switch (d.kind) {
    case "incomplete":
      return "Some socket requirements could not be confirmed";
    case "over-energy":
      return "Armor exceeds its energy capacity";
    case "empty":
      return "The slot is empty";
    case "partial-loadout":
      return "The loadout doesn't set all five armor pieces";
    case "missing":
      return d.item === "subclass" || d.item === "artifact"
        ? `The ${d.item} in the slot is a different one`
        : `${d.item} isn't in the slot`;
    case "unrecorded":
      return d.item === "subclass" || d.item === "artifact"
        ? `The slot doesn't record the ${d.item}'s plugs`
        : `The slot doesn't record ${d.item}'s mods`;
    case "unsaved-socket":
      return `${d.item}: a mod socket isn't saved in the slot`;
    case "protected-shader":
      return `${d.item} wears a shader that couldn't be put back`;
    case "plug": {
      const describe = (hash: number) => {
        const cost = manifest.def("DestinyInventoryItemDefinition", hash)?.plug?.energyCost?.energyCost;
        return cost ? `${plugName(hash)} (${cost} energy)` : plugName(hash);
      };
      const has = d.current === undefined ? "nothing" : describe(d.current);
      const wants = d.wanted === undefined ? "leaves it empty" : `has ${describe(d.wanted)}`;
      return `${itemName(d.item)}: the slot has ${has}, the loadout ${wants}`;
    }
  }
}

/** The line under the Apply dialog's slot list. */
function checkNotice(view: SetCheckView): ReactNode {
  switch (view.kind) {
    case "idle":
      return null;
    case "checking":
      return "Checking with Bungie…";
    case "error":
      return (
        <span className="text-warning">
          {view.error.replace(/\.?$/, ".")}{" "}
          {view.checkAgain ? "Check again in a few seconds." : "Close this and try again."}
        </span>
      );
    case "stale":
      return "Bungie sent an older copy of your slots. Check again in a few seconds.";
    case "no-profile":
      return "Bungie did not send your inventory. Check again before applying.";
    case "checked":
      return "Checked against the game just now.";
  }
}

/**
 * What running a set will do, slot by slot, before anything is overwritten. It opens
 * checking the game (see checkActivitySet) and lists what differs in each slot. When
 * Bungie sends an older copy of the slots, Check again re-runs that check in place.
 */
function RunConfirmDialog({
  set,
  open,
  loadouts,
  check,
  manifest,
  onCheckAgain,
  onOpenChange,
  onConfirm,
}: {
  set: ActivitySet;
  open: boolean;
  loadouts: readonly SavedLoadout[];
  /** The dialog's latest check; `checking` until Bungie answers. */
  check: SetCheckState;
  manifest: Manifest;
  onCheckAgain: () => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: (forceAll: boolean) => void;
}) {
  const [forceAll, setForceAll] = useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next) setForceAll(false);
    onOpenChange(next);
  };
  const view = setCheckView(check);
  const checking = view.kind === "checking";
  const staging = check.result?.ok && check.result.staging;
  const planByIndex = "plans" in view ? new Map(view.plans.map((p) => [p.index, p])) : undefined;
  const className = CLASS_NAMES[set.classType] ?? "character";
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle>Apply {set.name} to the game?</DialogTitle>
          <DialogDescription>
            Each loadout is equipped on your {className} and saved over its in-game slot. Slots
            that already match are skipped and keep their saved weapons and fashion. Updates save
            your current weapons where unspecified. Gear may move through the vault. The last
            available loadout goes on at the end.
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
                  : plan
                    ? PREVIEW_BADGE[plan.kind]
                    : undefined;
            const title = blocked
              ? plan.name ?? "Unavailable"
              : saved
                ? saved.loadout.name
                : "Deleted loadout (skipped)";
            const differences = !forceAll && plan && plan.kind !== "blocked" ? plan.differences : [];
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
                {plan && !blocked && plan.moves && <span className="ml-15 text-xs">Move {plan.moves.map(item => item.name).join(", ")}</span>}
                {!forceAll && plan && !blocked && plan.notes?.map((note, i) =>
                  <span key={i} className="ml-15 text-xs text-muted-foreground">
                    {note.kind === "unavailable" ? "An optional item in this slot is no longer available"
                      : `Keeps the slot’s ${note.piece} ${note.socket}, which differs from the current piece`}
                  </span>)}
                {blocked && <span className="ml-15 text-xs text-warning">{plan.reason}</span>}
                {differences.length > 0 && (
                  <ul className="text-muted-foreground ml-15 flex flex-col gap-0.5 text-xs leading-4">
                    {differences.slice(0, SHOWN_DIFFERENCES).map((d, i) => (
                      <li key={i} className="break-words">
                        {describeDifference(d, manifest)}
                      </li>
                    ))}
                    {hidden > 0 && <li>and {hidden} more</li>}
                  </ul>
                )}
              </li>
            );
          })}
          {staging && staging.room.map((move, i) => <li key={`move-${i}`} className="text-xs">Make room by moving {move.item.name} to {move.to.kind === "vault" ? "the vault" : move.to.equipped ? "the equipped slot" : "another character"}</li>)}
          {staging && staging.left.map((item, i) => <li key={`left-${i}`} className="text-xs text-warning">{item.name && `${item.name} — `}{item.reason}</li>)}
        </ol>
        <p aria-live="polite" className="text-muted-foreground text-xs leading-4 empty:hidden">
          {checkNotice(view)}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={forceAll} onCheckedChange={(v) => setForceAll(v === true)} />
          <span>Re-save all slots (don&apos;t skip matching ones)</span>
        </label>
        <DialogFooter>
          {(view.checkAgain || !!(staging && staging.left.length)) && (
            <Button variant="outline" className="gap-1.5 sm:mr-auto" onClick={onCheckAgain} disabled={checking}>
              <HugeiconsIcon icon={RefreshIcon} className={cn(checking && "animate-spin")} aria-hidden />
              Check again
            </Button>
          )}
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={view.kind !== "checked" || !!(staging && staging.left.length) || !view.plans.some(p => p.kind !== "blocked")}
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
  status,
  saveAttention,
  onSaveAttentionEnd,
  onSave,
  onDiscard,
  onRun,
  onStop,
  onMoveGear,
  onCheck,
  manifest,
}: {
  /** The working copy; its name may still be blank. */
  set: ActivitySet;
  loadouts: readonly SavedLoadout[];
  status: SetFooterStatus;
  /** Above 0 pulses Save, pointing out what's unsaved; a new value replays it. */
  saveAttention: number;
  onSaveAttentionEnd: () => void;
  onSave: () => void;
  onDiscard: () => void;
  onRun: (set: ActivitySet, forceAll: boolean, preview?: SetCheck) => void;
  onStop: () => void;
  onMoveGear: (set: ActivitySet) => void;
  /** Re-reads the game and plans every slot of `set` (see checkActivitySet). */
  onCheck: (set: ActivitySet) => Promise<SetCheck>;
  manifest: Manifest;
}) {
  const [confirming, setConfirming] = useState(false);
  // Each open checks again, and so does Check again; a check that lands after the dialog
  // closed only fills the closed dialog, and the next mutate() drops it. Not reset on
  // close, so the dialog keeps its content while it fades out. `again` is unused by the
  // check: it rides in the variables so the dialog reads which button started the running
  // check from the same mutation (v5 swaps variables and clears data on each mutate()).
  const check = useMutation({
    mutationFn: ({ set: s }: { set: ActivitySet; again: boolean }) => onCheck(s),
  });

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
            onClick={() => {
              setConfirming(true);
              check.mutate({ set, again: false });
            }}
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
            check={{
              checking: check.isPending,
              again: check.variables?.again ?? false,
              result: check.data,
              failed: check.isError,
            }}
            manifest={manifest}
            onCheckAgain={() => check.mutate({ set, again: true })}
            onOpenChange={(next) => !next && setConfirming(false)}
            onConfirm={(forceAll) => {
              setConfirming(false);
              onRun(set, forceAll, check.data);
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
