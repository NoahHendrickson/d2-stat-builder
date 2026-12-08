"use client";

import { moveItem } from "../move-item";
import { getSetting, setSetting, useSetting } from "../settings/synced-settings";
import type { SavedLink } from "./links";

// Stored and synced to the account by synced-settings.ts.

export function useLinks(): SavedLink[] {
  return useSetting("links");
}

export function addLink({ name, url }: Omit<SavedLink, "id">): void {
  // Keys in parseLinks's order: the sync compares JSON, and a mismatch would leave the list
  // "unpushed", so this browser's next load would overwrite another device's newer order.
  setSetting("links", [...getSetting("links"), { id: crypto.randomUUID(), name, url }]);
}

export function updateLink(id: string, patch: Omit<SavedLink, "id">): void {
  setSetting(
    "links",
    getSetting("links").map((l) => (l.id === id ? { ...l, ...patch } : l)),
  );
}

export function removeLink(id: string): void {
  setSetting(
    "links",
    getSetting("links").filter((l) => l.id !== id),
  );
}

/** Put a link at `to` in the list; the ones in between shift over. The array's order is the saved order. */
export function moveLink(id: string, to: number): void {
  const links = getSetting("links");
  const from = links.findIndex((l) => l.id === id);
  if (from < 0 || to < 0 || to >= links.length || from === to) return;
  setSetting("links", moveItem(links, from, to));
}
