"use client";

import { useCallback, useState } from "react";

/**
 * Lazy dialogs: a dialog few sessions open (Dream build, the set roll grid, set
 * popularity, the build Save drawer) is a `next/dynamic` import, kept out of the page's
 * first load. It's still rendered from mount, closed: a lazy component suspends on its
 * first render and React holds that reveal for about 300 ms, so mounting it on the click
 * would delay the first open by that much. Rendered early, its chunk loads in the
 * background instead.
 *
 * The rule that keeps that cheap: a closed dialog takes `null` for its data and renders
 * nothing for it (Base UI doesn't mount closed popup content either). `useLazyDialog`
 * holds that data. It stays set after the dialog closes, so the content holds through the
 * exit animation, and `session` counts the opens, for a form that should start fresh on
 * each one (use it as a key).
 */
export function useLazyDialog<T>() {
  const [state, setState] = useState<{ open: boolean; data: T | null; session: number }>({
    open: false,
    data: null,
    session: 0,
  });
  /** Open the dialog on `data`. */
  const show = useCallback((data: T) => {
    setState((prev) => ({ open: true, data, session: prev.session + 1 }));
  }, []);
  /** For the dialog's `onOpenChange`: closing keeps the data; it opens only through `show`. */
  const onOpenChange = useCallback((open: boolean) => {
    if (!open) setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  return { ...state, show, onOpenChange };
}
