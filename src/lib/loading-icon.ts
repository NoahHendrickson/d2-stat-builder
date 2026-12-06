"use client";

import { useSyncExternalStore } from "react";

/** The pixel-art exotic icons the loading animation cycles through (Figma 217:5013). */
export const LOADING_ICONS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
  id: `icon-${n}`,
  src: `/loading-icons/icon-${n}.svg`,
}));

/** The icon the loading animation starts on until the player picks one in Settings. */
export const DEFAULT_LOADING_ICON = "icon-2";

/** Named for when this picked the tab icon; kept so saved picks survive. */
const LEGACY_STORAGE_KEY = "stat-builder:site-icon";

// Same module-store shape as use-links: the server and the hydrating render see the
// default, then the client snapshot reads localStorage; other tabs follow via `storage`.
let iconValue: string | null = null;
const listeners = new Set<() => void>();

function parseIcon(raw: string | null): string {
  return LOADING_ICONS.some((i) => i.id === raw) ? (raw as string) : DEFAULT_LOADING_ICON;
}

function getIcon(): string {
  if (iconValue === null) {
    try {
      iconValue = parseIcon(localStorage.getItem(LEGACY_STORAGE_KEY));
    } catch {
      iconValue = DEFAULT_LOADING_ICON;
    }
  }
  return iconValue;
}

function onStorage(e: StorageEvent) {
  if (e.key !== LEGACY_STORAGE_KEY) return;
  iconValue = parseIcon(e.newValue);
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export function setLoadingIcon(id: string): void {
  iconValue = parseIcon(id);
  try {
    localStorage.setItem(LEGACY_STORAGE_KEY, iconValue);
  } catch {
    // Persistence is best-effort — quota / privacy modes are ignored.
  }
  for (const l of listeners) l();
}

export function useLoadingIcon(): { id: string; src: string } {
  const id = useSyncExternalStore(subscribe, getIcon, () => DEFAULT_LOADING_ICON);
  return LOADING_ICONS.find((i) => i.id === id) ?? LOADING_ICONS[1];
}
