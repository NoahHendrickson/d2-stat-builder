"use client";

import { useEffect, useRef, useState } from "react";
import { createValueStore, type ValueStore } from "./value-store";

/**
 * Grace window before showing the progress bar / skeletons. Searches that finish faster
 * than this land straight into results instead of flashing skeletons or adding a ~200 ms
 * sweep delay after the worker has already replied.
 */
const SHOW_DELAY_MS = 80;

/**
 * Smooths raw progress into a fluid displayed value. Runs that finish within
 * `SHOW_DELAY_MS` skip the loading indicator entirely so results appear immediately.
 * Longer runs reveal a rAF-smoothed bar that eases toward the reported progress (with a
 * slight forward trickle so it never sits dead) and sweeps to 100% once the run finishes.
 *
 * The per-frame value is written to a value store, NOT React state: only the progress
 * bar subscribes (`useStoreValue`), so the 60 Hz loop never re-renders the component
 * that owns the search. `showLoading` is React state because it flips at most twice per run.
 */
export function useSmoothedProgress(
  progress: ValueStore<number>,
  running: boolean,
  runId: number,
): { displayedProgress: ValueStore<number>; showLoading: boolean } {
  const [displayed] = useState(() => createValueStore(0));
  const [showLoading, setShowLoading] = useState(false);
  // The rAF loop and delay timer read `running` live; keep it in a ref, updated after
  // commit (no ref writes during render).
  const runningRef = useRef(running);
  useEffect(() => {
    runningRef.current = running;
  }, [running]);
  const seenRunId = useRef(runId);

  // Each new run (including one superseding an in-flight run) resets the bar fraction.
  useEffect(() => {
    if (runId === seenRunId.current) return;
    seenRunId.current = runId;
    displayed.set(0);
  }, [runId, displayed]);

  // Only reveal the loading UI if the run is still live past the grace window.
  useEffect(() => {
    if (!running || showLoading) return;
    const timer = setTimeout(() => {
      if (runningRef.current) setShowLoading(true);
    }, SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [running, runId, showLoading]);

  useEffect(() => {
    if (!showLoading) return;
    let raf = 0;
    let last = performance.now();
    const tick = (nowTs: number) => {
      // rAF timestamps can predate the performance.now() that seeded `last` — clamp so
      // a bogus negative dt can't run the easing math backwards.
      const dt = Math.max(0, Math.min(0.1, (nowTs - last) / 1000));
      last = nowTs;
      const p = progress.get();
      const prev = displayed.get();
      let next: number;
      if (runningRef.current) {
        // Track the live progress near-real-time; when it's quiet, trickle forward
        // slowly but never more than a touch ahead of the real value.
        const eased = prev + Math.max(0, p - prev) * (1 - Math.exp(-14 * dt));
        const trickle = Math.min(prev + dt * 0.04, p + 0.06);
        next = Math.min(0.98, Math.max(prev, eased, trickle));
      } else {
        // Run finished — sweep quickly to full, then hand back to the results.
        next = prev + (1 - prev) * (1 - Math.exp(-25 * dt));
        if (next >= 0.995) {
          displayed.set(0);
          setShowLoading(false);
          return;
        }
      }
      displayed.set(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [showLoading, progress, displayed]);

  return { displayedProgress: displayed, showLoading };
}
