"use client";

import { useEffect, useSyncExternalStore } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cancel01Icon, Loading03Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { TooltipLabel } from "@/components/ui/tooltip";
import { ArmorThumb } from "@/components/armor-thumb";
import { toast } from "@/lib/toast";
import {
  cancelApplyProgress,
  dismissApplyProgress,
  getApplyProgress,
  subscribeApplyProgress,
  type ApplyProgressState,
  type ApplyStep,
} from "@/lib/loadouts/apply-progress";
import { cn } from "@/lib/utils";

const SUCCESS_DISMISS_MS = 2800;

const WORDS = {
  apply: {
    start: "Applying",
    base: "apply",
    doing: "applying",
    done: "applied",
    cancelled: "Steps that already ran stay applied. Dimmed ones never ran.",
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
 * Publishes the card's height plus a 12px gap on <html> as --apply-card-lift, so the
 * toast stack sits above the card instead of over its Cancel button and step grid.
 */
function publishCardLift(el: HTMLDivElement) {
  const root = document.documentElement;
  const observer = new ResizeObserver(([entry]) => {
    root.style.setProperty("--apply-card-lift", `${entry.borderBoxSize[0].blockSize + 12}px`);
  });
  observer.observe(el);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--apply-card-lift");
  };
}

/** Apply-loadout progress — floats on the main column so it outlives a collapsed sidebar / closed drawer. */
export function ApplyProgressSection() {
  const state = useSyncExternalStore(subscribeApplyProgress, getApplyProgress, () => null);

  useEffect(() => {
    if (state?.finished !== "ok" || state.notes.length > 0) return;
    const t = window.setTimeout(dismissApplyProgress, SUCCESS_DISMISS_MS);
    return () => window.clearTimeout(t);
  }, [state?.finished, state?.session, state?.notes.length]);

  if (!state || state.steps.length === 0) return null;

  const done = state.steps.filter((s) => s.status === "ok" || s.status === "fail").length;
  const words = WORDS[state.action];
  const title = titleFor(state.name, state.finished, words);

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
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium">{title}</h2>
          {state.batch && (
            <p className="text-muted-foreground truncate text-xs">{state.batch}</p>
          )}
          <p className="text-muted-foreground text-xs tabular-nums">
            {done}/{state.steps.length}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={dismissApplyProgress}
        >
          <HugeiconsIcon icon={Cancel01Icon} aria-hidden />
        </Button>
      </div>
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
      {state.cancellable && !state.finished && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={state.cancelling}
          onClick={() =>
            cancelApplyProgress().catch(() => toast.error("Couldn't cancel — try again"))
          }
        >
          {state.cancelling && (
            <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
          )}
          {state.cancelling ? "Cancelling" : "Cancel"}
        </Button>
      )}
    </div>
  );
}
