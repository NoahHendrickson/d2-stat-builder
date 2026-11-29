"use client";

import { useEffect } from "react";

// Stops the player leaving a screen with unsaved work. The screen registers how to ask;
// anything that navigates goes through `leaveOrAsk`. A module rather than a context. Two
// screens can hold unsaved work at once (tabs stay mounted), so each registers its own
// entry and removes only that one; the newest asks first.

type AskToLeave = (go: () => void) => void;

const asks: AskToLeave[] = [];

/**
 * Run `go` now, or hand it to the screens with unsaved work: each asks in turn (newest
 * first), and `go` runs once all of them agree to discard.
 */
export function leaveOrAsk(go: () => void): void {
  const pending = [...asks].reverse();
  const next = (i: number): void => (i < pending.length ? pending[i](() => next(i + 1)) : go());
  next(0);
}

/** Whether leaving would have to ask first. */
export function hasUnsavedChanges(): boolean {
  return asks.length > 0;
}

/**
 * While `unsaved`, in-app navigation calls `askToLeave` (keep it stable) instead of going,
 * and the browser warns before a reload or closing the tab. The browser's back button
 * isn't caught, so keep the work somewhere that survives the screen unmounting.
 */
export function useUnsavedChangesGuard(unsaved: boolean, askToLeave: AskToLeave): void {
  useEffect(() => {
    if (!unsaved) return;
    asks.push(askToLeave);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      const i = asks.lastIndexOf(askToLeave);
      if (i >= 0) asks.splice(i, 1);
      window.removeEventListener("beforeunload", warn);
    };
  }, [unsaved, askToLeave]);
}
