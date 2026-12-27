"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cancel01Icon, Loading03Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { TooltipLabel } from "@/components/ui/tooltip";
import { ArmorThumb } from "@/components/armor-thumb";
import { toast } from "@/lib/toast";
import { getToastViewportRect } from "@/components/ui/toast";
import { toastLiftPx } from "@/lib/toast-clearance";
import {
  cancelApplyProgress,
  checkingLabel,
  dismissApplyProgress,
  estimateRemainingMs,
  formatEta,
  getApplyProgress,
  subscribeApplyProgress,
  type ApplyProgressState,
  type ApplyStep,
} from "@/lib/loadouts/apply-progress";
import { useGearJob, type SetRunJob, type SetSlotProgress } from "@/lib/loadouts/gear-job";
import { cn } from "@/lib/utils";

const SUCCESS_DISMISS_MS = 2800;

const WORDS = {
  apply: {
    start: "Applying",
    base: "apply",
    doing: "applying",
    done: "applied",
    cancelled: "Steps that already ran stay applied. Dimmed ones didn't finish.",
    noteSeparator: " · ",
  },
  move: {
    start: "Moving",
    base: "move",
    doing: "moving",
    done: "moved",
    cancelled: "Items that already moved stay there. Dimmed ones never moved.",
    noteSeparator: "\n",
  },
} satisfies Record<ApplyProgressState["action"], Record<string, string>>;
type Words = (typeof WORDS)[ApplyProgressState["action"]];

function Cell({ step, words }: { step: ApplyStep; words: Words }) {
  const state =
    step.status === "ok"
      ? step.message
        ? `${words.done} · ${step.message}`
        : words.done
      : step.status === "fail"
        ? step.message ?? "failed"
        : step.status === "active"
          ? words.doing
          : step.status === "staged"
            ? "on your character, waiting to equip"
            : step.status === "skipped"
              ? "cancelled"
              : "waiting";
  const label = [step.name, state].join(" · ");
  return (
    <TooltipLabel label={label}>
      <span
        role="listitem"
        aria-label={label}
        className={cn(
          "relative flex aspect-square w-full min-w-0 items-center justify-center border border-input leading-none",
          (step.status === "pending" || step.status === "skipped") && "opacity-40",
          step.status === "active" && "border-foreground d2-tile-selected",
          step.status === "ok" && "border-positive",
          step.status === "fail" && "border-destructive",
        )}
      >
        {step.icon ? (
          <ArmorThumb
            icon={step.icon}
            watermark={step.watermark}
            size={32}
            masterworked={step.masterworked}
            gearTier={step.gearTier}
            className="size-full"
          />
        ) : (
          <span className="bg-muted block size-full" aria-hidden />
        )}
        {step.status === "active" && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/40">
            <HugeiconsIcon icon={Loading03Icon} className="size-3 animate-spin text-white" aria-hidden />
          </span>
        )}
        {step.status === "ok" && (
          <span className="absolute -top-0.5 -right-1 flex size-3 items-center justify-center rounded-none bg-positive text-black">
            <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="size-2" aria-hidden />
          </span>
        )}
        {step.status === "fail" && (
          <span className="bg-destructive absolute -top-0.5 -right-1 flex size-3 items-center justify-center rounded-none text-white dark:text-black">
            <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} className="size-2" aria-hidden />
          </span>
        )}
      </span>
    </TooltipLabel>
  );
}

function titleFor(name: string, finished: ApplyProgressState["finished"], words: Words) {
  if (finished === "ok") return `${name} ${words.done}`;
  if (finished === "cancelled") return `Stopped ${words.doing} ${name}`;
  if (finished === "partial") return `Partially ${words.done} ${name}`;
  if (finished === "fail") return `Couldn't ${words.base} ${name}`;
  return `${words.start} ${name}`;
}

/**
 * Publishes on <html> as --apply-card-lift how far the toast stack must rise to sit
 * above the card instead of over its Cancel button and step grid: nothing when the card
 * is beside the toasts. Rechecked when the card or its parent resizes: the card renders
 * straight into the shell's flex-1 main column (app-shell.tsx), which resizes on a
 * sidebar toggle or window resize, moving the card sideways without resizing it. Keep the
 * card a direct child of that column, or observe the column another way.
 */
function publishCardLift(el: HTMLDivElement) {
  const root = document.documentElement;
  const update = () => {
    const lift = toastLiftPx(el.getBoundingClientRect(), getToastViewportRect());
    root.style.setProperty("--apply-card-lift", `${lift}px`);
  };
  const observer = new ResizeObserver(update);
  observer.observe(el);
  if (el.parentElement) observer.observe(el.parentElement);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--apply-card-lift");
  };
}

const SLOT_STATUS_LABEL: Record<SetSlotProgress["status"], string> = {
  pending: "waiting",
  active: "applying",
  updated: "saved",
  relabeled: "relabeled",
  emptied: "emptied",
  matched: "already matched",
  failed: "failed",
};

function SetRunHeader({ setRun }: { setRun: SetRunJob }) {
  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <div className="min-w-0">
        <p className="text-muted-foreground truncate text-xs">
          {setRun.setName}
          {setRun.position > 0 && ` · ${setRun.position} of ${setRun.total}`}
        </p>
        {setRun.phase && (
          <p className="text-muted-foreground truncate text-xs">{setRun.phase}</p>
        )}
      </div>
      {setRun.slots.length > 0 && (
        <div role="list" aria-label="Activity set slots" className="flex flex-wrap gap-1">
          {setRun.slots.map((slot) => {
            const detail =
              slot.status === "failed" ? `failed · ${slot.reason}` : SLOT_STATUS_LABEL[slot.status];
            const label = `Slot ${slot.index + 1} · ${slot.name} · ${detail}`;
            const done =
              slot.status === "updated" ||
              slot.status === "relabeled" ||
              slot.status === "emptied" ||
              slot.status === "matched";
            return (
              <TooltipLabel key={slot.index} label={label}>
                <span
                  role="listitem"
                  aria-label={label}
                  className={cn(
                    "flex h-5 min-w-6 items-center justify-center border border-input px-1 text-[10px] font-medium tabular-nums",
                    slot.status === "pending" && "opacity-40",
                    slot.status === "active" && "border-foreground d2-tile-selected",
                    done && "border-positive text-positive",
                    slot.status === "matched" && "opacity-75",
                    slot.status === "failed" && "border-destructive text-destructive",
                  )}
                >
                  {slot.index + 1}
                </span>
              </TooltipLabel>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Counts down during an insert, which takes Bungie seconds to answer. */
function TimeLeft({ state }: { state: ApplyProgressState }) {
  const insertStartedAt = state.finished ? undefined : state.plugTiming?.activeStartedAt;
  const [now, setNow] = useState<number>();
  useEffect(() => {
    if (insertStartedAt === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [insertStartedAt]);
  const eta = formatEta(estimateRemainingMs(state, now));
  // Not read out on every tick: the card is a live region.
  return eta && <span aria-live="off">{` · ${eta}`}</span>;
}

function ApplySteps({ state }: { state: ApplyProgressState }) {
  const words = WORDS[state.action];
  const done = state.steps.filter((s) => s.status === "ok" || s.status === "fail").length;
  const status = state.phase ?? checkingLabel(state);

  return (
    <>
      <p className="text-muted-foreground shrink-0 truncate text-xs tabular-nums">
        {status ?? `${done}/${state.steps.length}`}
        {!status && <TimeLeft state={state} />}
      </p>
      {/* -m-1 p-1 leaves room for the status badges, which scrolling would clip. */}
      <div className="d2-scroll -m-1 flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-1">
        <div role="list" className="grid grid-cols-6 gap-1.5">
          {state.steps.map((step) => (
            <Cell key={step.id} step={step} words={words} />
          ))}
        </div>
        {state.finished === "cancelled" && (
          <p className="text-muted-foreground text-xs">{words.cancelled}</p>
        )}
        {state.finished && state.notes.length > 0 && (
          <p className="text-muted-foreground text-xs whitespace-pre-line">
            {state.notes.join(words.noteSeparator)}
          </p>
        )}
      </div>
    </>
  );
}

function ProgressCard({
  title,
  onDismiss,
  footer,
  children,
}: {
  title: string;
  onDismiss: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      ref={publishCardLift}
      role="status"
      aria-live="polite"
      aria-label={title}
      className={cn(
        // A fixed 6-across grid keeps it square-ish. On Slate the menu fill reads too
        // blue for a card this big: same lift, less hue.
        "d2-glass [.dark[data-app-theme=slate]_&]:[--glass-tint:rgb(68_76_92/92%)] flex w-60 flex-col gap-3 p-3 text-popover-foreground",
        // Pinned to the main column's bottom-left (its contain-layout is the containing
        // block): top-left sat on the Items search and every page's filter row. Sits
        // above whatever publishes --app-bottom-inset (the phone Builds bar).
        // Capped so a long run's header, Cancel and the toasts above it stay on screen.
        "max-h-3/5",
        "absolute bottom-[calc(max(var(--app-bottom-inset,0px),env(safe-area-inset-bottom))+0.75rem)] left-3 z-40 lg:bottom-4 lg:left-4",
        "animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none",
      )}
    >
      <div className="flex shrink-0 items-start justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium">{title}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <HugeiconsIcon icon={Cancel01Icon} aria-hidden />
        </Button>
      </div>
      {children}
      {footer}
    </div>
  );
}

/** Apply-loadout progress — floats on the main column so it outlives a collapsed sidebar / closed drawer. */
export function ApplyProgressSection() {
  const state = useSyncExternalStore(subscribeApplyProgress, getApplyProgress, () => null);
  const setRun = useGearJob("set-run");
  // Lets the player close the card during a set run without stopping the run itself;
  // automatically resets once the run finishes so the next run always shows.
  const [hiddenDuringRun, setHiddenDuringRun] = useState(false);
  if (hiddenDuringRun && !setRun) setHiddenDuringRun(false);

  useEffect(() => {
    if (setRun || state?.finished !== "ok" || state.notes.length > 0) return;
    const t = window.setTimeout(dismissApplyProgress, SUCCESS_DISMISS_MS);
    return () => window.clearTimeout(t);
  }, [setRun, state?.finished, state?.session, state?.notes.length]);

  const setHidden = setRun !== null && hiddenDuringRun;
  const activeSetRun = setHidden ? null : setRun;
  const activeApply = !setHidden && state && state.steps.length > 0 ? state : null;
  if (!activeApply && !activeSetRun) return null;

  const title = activeApply
    ? titleFor(activeApply.name, activeApply.finished, WORDS[activeApply.action])
    : `Applying ${activeSetRun!.setName}`;

  const onDismiss = () => {
    if (setRun) setHiddenDuringRun(true);
    dismissApplyProgress();
  };

  const footer =
    activeApply && activeApply.cancellable && !activeApply.finished ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={activeApply.cancelling}
        onClick={() =>
          cancelApplyProgress().catch(() => toast.error("Couldn't cancel — try again"))
        }
      >
        {activeApply.cancelling && (
          <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
        )}
        {activeApply.cancelling ? "Cancelling" : "Cancel"}
      </Button>
    ) : activeSetRun?.stop ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={activeSetRun.stopping}
        onClick={activeSetRun.stop}
      >
        {activeSetRun.stopping && (
          <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
        )}
        {activeSetRun.stopping ? "Stopping" : activeSetRun.stopLabel ?? "Stop"}
      </Button>
    ) : undefined;

  return (
    <ProgressCard title={title} onDismiss={onDismiss} footer={footer}>
      {activeSetRun && <SetRunHeader setRun={activeSetRun} />}
      {activeApply && <ApplySteps state={activeApply} />}
    </ProgressCard>
  );
}
