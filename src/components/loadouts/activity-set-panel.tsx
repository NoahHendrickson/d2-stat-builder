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
import { slotsInOrder, type ActivitySet } from "@/lib/loadouts/activity-sets";
import {
  setCheckView,
  type SetCheck,
  type SetCheckState,
  type SetCheckView,
} from "@/lib/loadouts/set-check";
import type { SetFooterStatus } from "@/lib/loadouts/set-draft";
import type { SetSlotPlan, SlotDifference, SlotMatchKind } from "@/lib/loadouts/slot-match";
import { disabledModWarnings } from "@/lib/loadouts/compile-loadout";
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
import { inGameSlotName } from "@/components/loadouts/ingame-slot-grid";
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

function slotBadge(view: SetCheckView, plan: SetSlotPlan | undefined, forceAll: boolean, deleted: boolean) {
  if (deleted || plan?.kind === "blocked") return { text: "Skipped", className: "text-warning" };
  switch (view.kind) {
    case "unsure":
      return { text: "Unsure", className: "text-warning" };
    case "checked":
      if (!plan) return;
      if (forceAll || view.forced) return { text: "Re-save", className: "text-muted-foreground" };
      return PREVIEW_BADGE[plan.kind];
    case "error":
    case "idle":
    case "checking":
      return;
  }
}

/**
 * A slot the set keeps empty, in the Apply dialog: the loadout applying it deletes, if any.
 * With `skipped`, another slot can't be applied, so this one won't be emptied either.
 */
function KeptEmptyRow({ index, view, skipped }: { index: number; view: SetCheckView; skipped: boolean }) {
  const read = view.kind === "checked" || view.kind === "unsure" ? view : undefined;
  const slot = read?.emptying.find((s) => s.index === index);
  return (
    <li className="flex min-w-0 items-baseline gap-3">
      <span className="d2-label w-12 shrink-0 text-[10px]">Slot {index + 1}</span>
      <span className={cn("min-w-0 flex-1 truncate", !slot && "text-muted-foreground")}>
        {read && slot ? inGameSlotName(slot, read.inGame.identifiers) : "Kept empty"}
      </span>
      {slot ? (
        <span className={cn("shrink-0 text-xs", skipped ? "text-warning" : "text-destructive")}>
          {skipped ? "Skipped" : "Delete"}
        </span>
      ) : (
        view.kind === "checked" && <span className="text-positive shrink-0 text-xs">Matches</span>
      )}
    </li>
  );
}

/** One line of what differs in a slot, for the Apply dialog. */
function describeDifference(d: SlotDifference, manifest: Manifest): ReactNode {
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
      const current = d.current === undefined ? "Empty" : describe(d.current);
      const wanted = d.wanted === undefined ? "Empty" : describe(d.wanted);
      return <><span className="mr-2">{itemName(d.item)}</span>{" "}{current} → {wanted}</>;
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
    case "unsure":
      return <>
        {view.reason === "slots"
          ? "Couldn’t verify your latest slots. Apply will update all available slots."
          : "Couldn’t verify your current inventory. Apply will retry and update all available slots."}
        {view.applyBlocker && (
          <span className="d2-scroll text-warning block max-h-20 overflow-y-auto whitespace-pre-line">
            The last check found a problem. {view.applyBlocker}
          </span>
        )}
      </>;
    case "checked":
      return view.applyBlocker
        ? <span className="d2-scroll text-warning block max-h-20 overflow-y-auto whitespace-pre-line">{view.applyBlocker}</span>
        : "Checked against the game just now.";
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
  const view = setCheckView(check, forceAll);
  const checking = view.kind === "checking";
  const checked = view.kind === "checked" ? view : undefined;
  const unsure = view.kind === "unsure";
  const rotating = unsure ? view.rotation : checked?.staging.rotation;
  const room = unsure ? view.room : checked?.staging.room ?? [];
  const emptying = unsure ? view.emptying : checked?.emptying ?? [];
  // Then the run deletes nothing (see set-emptying.ts).
  const incomplete =
    set.slots.some((s) => !loadouts.some((l) => l.id === s.loadoutId)) ||
    !!checked?.plans.some((p) => p.kind === "blocked");
  const canApply = unsure
    ? set.slots.some(s => loadouts.some(l => l.id === s.loadoutId))
    : checked && !checked.applyBlocker;
  const className = CLASS_NAMES[set.classType] ?? "character";
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle>Apply {set.name} to the game?</DialogTitle>
          <DialogDescription>
            {!unsure && (forceAll ? "Re-save all available slots. " : "Slots matching the specified gear and settings are skipped. ")}
            Updates overwrite in-game slots and save current weapons where unspecified. Gear may
            move through the vault. Your {className} equips the last available loadout.
            {room.some(step => step.replaces) &&
              " Other characters will equip spares so the gear they’re wearing can transfer."}
            {emptying.length > 0 && (incomplete
              ? " Slots this set keeps empty are left alone, because another slot can’t be applied."
              : " Once every other slot is saved, loadouts in slots this set keeps empty are deleted, which can’t be undone.")}
            {rotating && " Gear moves one slot at a time. Pieces from saved slots may stay in the vault."}
          </DialogDescription>
        </DialogHeader>
        {/* Ten slots with their differences can outgrow the screen: the dialog stops at the
            screen's height and only this list gives way, scrolling, so the buttons stay. */}
        <ol className="d2-scroll flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain text-sm">
          {slotsInOrder(set).map((s) => {
            if (s.keptEmpty) return <KeptEmptyRow key={s.index} index={s.index} view={view} skipped={incomplete} />;
            const saved = loadouts.find((l) => l.id === s.loadoutId);
            const plan = checked?.plans.find((p) => p.index === s.index);
            const blocked = plan?.kind === "blocked";
            const badge = slotBadge(view, plan, forceAll, !saved);
            const title = saved?.loadout.name ?? "Deleted loadout";
            const differences = !forceAll && saved && plan?.kind === "apply" ? plan.differences : [];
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
                {blocked && saved && <span className="ml-15 text-xs text-warning">{plan.reason}</span>}
                {plan && !blocked && disabledModWarnings(plan.compiled, manifest).map(warning => (
                  <span key={warning} className="ml-15 text-xs text-warning">{warning}</span>
                ))}
                {differences.length > 0 && (
                  <span className="text-muted-foreground ml-15 text-xs leading-4 break-words">
                    {describeDifference(differences[0], manifest)}
                    {differences.length > 1 && <span className="ml-1 whitespace-nowrap">+{differences.length - 1} more</span>}
                  </span>
                )}
              </li>
            );
          })}
          {checked?.staging.warning && <li className="text-xs text-warning">{checked.staging.warning}</li>}
          {room.length > 0 && (
            <li className="text-xs">
              <details>
                <summary className="cursor-pointer">Moves to make room ({room.length})</summary>
                {room.map((move, i) => (
                  <div key={i} className="text-muted-foreground">
                    {move.beforeSlot !== undefined && `Before slot ${move.beforeSlot + 1} · `}
                    {move.item.name}{rotating && ` (#${move.item.key.slice(-6)})`} → {move.to.kind === "vault" ? "Vault" : move.replaces ? `Equipped in place of ${move.replaces.name}` : move.to.equipped ? "Equipped" : "Another character"}
                  </div>
                ))}
              </details>
            </li>
          )}
        </ol>
        {checked && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox checked={forceAll} onCheckedChange={(v) => setForceAll(v === true)} />
            <span>Re-save all slots</span>
          </label>
        )}
        <p aria-live="polite" className="text-muted-foreground text-xs leading-4 break-words empty:hidden">
          {checkNotice(view)}
        </p>
        <DialogFooter>
          {view.checkAgain && (
            <Button variant="outline" className="gap-1.5 sm:mr-auto" onClick={onCheckAgain} disabled={checking}>
              <HugeiconsIcon icon={RefreshIcon} className={cn(checking && "animate-spin")} aria-hidden />
              Check again
            </Button>
          )}
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canApply}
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
        <Button variant="outline" className="w-full gap-1.5" onClick={onStop} disabled={status.stopping || !status.canStop}>
          <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
          {status.stopLabel ?? "Stop"}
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
