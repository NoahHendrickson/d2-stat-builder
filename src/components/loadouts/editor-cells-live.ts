"use client";

import { createContext, useDeferredValue } from "react";

/**
 * Whether the loadout editor's option cells (mods, subclass plugs) are fully mounted:
 * their tooltip triggers and icons. The editor drawer mounts its ~180 cells as plain
 * buttons first, at the same size and in the same state, so the drawer can start
 * sliding in at its final height on the frame after the click; the full cells replace
 * them a frame or two later, which looks like the icons loading. Everywhere else the
 * cells are always live.
 */
export const EditorCellsLive = createContext(true);

/** false on the editor's first render, true from the deferred render React schedules right after it. */
export function useEditorCellsLive(): boolean {
  return useDeferredValue(true, false);
}
