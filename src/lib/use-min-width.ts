"use client";

import { useSyncExternalStore } from "react";

interface MediaQueryStore {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => boolean;
}

const mediaQueryStores = new Map<string, MediaQueryStore>();
const serverSnapshot = () => false;

function getMediaQueryStore(query: string): MediaQueryStore {
  let store = mediaQueryStores.get(query);
  if (!store) {
    let mq: MediaQueryList | null = null;
    const list = () => (mq ??= window.matchMedia(query));
    store = {
      subscribe: (onChange) => {
        const current = list();
        current.addEventListener("change", onChange);
        return () => current.removeEventListener("change", onChange);
      },
      getSnapshot: () => list().matches,
    };
    mediaQueryStores.set(query, store);
  }
  return store;
}

/**
 * Whether `query` matches. The server (and the hydrating first client render) see
 * `false`; any later mount reads the media query synchronously, so a view mounted by
 * client-side navigation lays out for the real viewport on its first render instead of
 * flashing the narrow layout.
 */
export function useMediaQuery(query: string): boolean {
  const store = getMediaQueryStore(query);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
}

const minWidthQuery = (minWidth: number) => `(min-width: ${minWidth}px)`;

/** `true` once the viewport is at least `minWidth` px wide. */
export function useMinWidth(minWidth: number): boolean {
  return useMediaQuery(minWidthQuery(minWidth));
}

/**
 * The viewport is at least `minWidth` px wide, read now. For effects: there `useMinWidth`
 * may still hold the hydration snapshot (`false`) on a fresh load.
 */
export function matchesMinWidth(minWidth: number): boolean {
  return window.matchMedia(minWidthQuery(minWidth)).matches;
}

/** Tailwind `md`: below it, pages lay out for phones (the `max-md:` classes). */
export const PHONE_MAX_PX = 768;

/** Laid out for a phone: narrower than Tailwind `md`. Layout only; see useTouchFirst. */
export function usePhoneWidth(): boolean {
  return !useMinWidth(PHONE_MAX_PX);
}

/**
 * The main pointer is a finger (Tailwind's `pointer-coarse`): no hover, no drag, and
 * likely no keyboard, at any width. For interaction, not layout.
 */
export function useTouchFirst(): boolean {
  return useMediaQuery("(pointer: coarse)");
}
