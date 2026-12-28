"use client";

import { useSyncExternalStore } from "react";
import { createStore } from "@/lib/create-store";
import { toast } from "@/lib/toast";

// One thing equips or moves the player's gear at a time: two at once fight over the same
// slots. Every action that does so runs through runGearJob, which refuses to start while
// another is going. Items page jobs share their own serial queue.

/** Whose gear a move is for. */
export type GearMoveTarget =
  | { kind: "set"; setId: string }
  | { kind: "slot"; characterId: string; index: number };

export type SetSlotProgress =
  | { index: number; name: string; status: "pending" | "active" | "updated" | "relabeled" | "emptied" | "matched" }
  | { index: number; name: string; status: "failed"; reason: string };

/** What became of a slot; the run keeps its warnings for the summary. */
export type SlotOutcome =
  | { status: "pending" | "active" | "emptied" }
  | { status: "updated" | "relabeled" | "matched"; warnings: string[] }
  | { status: "failed"; reason: string };

export const slotSucceeded = (status: SetSlotProgress["status"]) =>
  status === "updated" || status === "relabeled" || status === "emptied" || status === "matched";

export interface SetRunJob {
  kind: "set-run";
  setId: string;
  setName: string;
  /** 1-based position of the slot being saved now. */
  position: number;
  total: number;
  /** Short status line while no individual loadout apply stream is active (startup, relabel, final equip). */
  phase?: string;
  /** Live per-slot status for the set progress strip. */
  slots: readonly SetSlotProgress[];
  /** Stops after the slot being saved now. */
  stop?: () => void;
  /** What the Stop button says, when stopping only skips a later step. */
  stopLabel?: string;
  stopping: boolean;
}

export interface GearMoveJob {
  kind: "move";
  target: GearMoveTarget;
  /** Stops after the item being moved now. Only there while items are moving. */
  stop?: () => void;
  stopping?: boolean;
}

export type GearJob =
  /** Equipping a loadout, build or outfit. */
  | { kind: "equip"; savingSlot?: boolean }
  /** Moving or equipping one armor piece. Quick, so these may overlap each other. */
  | { kind: "piece" }
  | { kind: "items" }
  | SetRunJob
  | GearMoveJob;

const WAIT_FOR: Record<GearJob["kind"], string> = {
  equip: "Wait for your gear to finish equipping",
  items: "Wait for your items to finish moving",
  piece: "Wait for your armor to finish moving",
  "set-run": "Wait for the activity set to finish",
  move: "Wait for your gear to finish moving",
};

interface Running {
  id: symbol;
  job: GearJob;
}

let gearGeneration = 0;
export const gearRevision = () => gearGeneration;

const running = createStore<readonly Running[]>([]);

function blockedLabel(kind: GearJob["kind"]): string | undefined {
  const other = running.get().find(({ job }) => !((kind === "piece" || kind === "items") && job.kind === kind));
  return other && WAIT_FOR[other.job.kind];
}

/**
 * Run `work` as the gear job `job`, letting go however it ends. While another job is going
 * nothing runs: a toast says what to wait for, and this resolves to undefined. `update`
 * changes what the job shows.
 */
export async function runGearJob<J extends GearJob, T>(
  job: J,
  work: (update: (patch: Partial<J>) => void) => Promise<T>,
): Promise<T | undefined> {
  const blocked = blockedLabel(job.kind);
  if (blocked) {
    toast.info(blocked);
    return undefined;
  }
  const id = Symbol(job.kind);
  running.set([...running.get(), { id, job }]);
  try {
    return await work((patch) =>
      running.set(running.get().map((r) => (r.id === id ? { id, job: { ...r.job, ...patch } as GearJob } : r))),
    );
  } finally {
    gearGeneration++;
    running.set(running.get().filter((r) => r.id !== id));
  }
}

function currentGearJob<K extends GearJob["kind"]>(kind: K): Extract<GearJob, { kind: K }> | null {
  const found = running.get().find(({ job }) => job.kind === kind);
  return (found?.job as Extract<GearJob, { kind: K }> | undefined) ?? null;
}

/** The running job of this kind, if any. */
export function useGearJob<K extends GearJob["kind"]>(kind: K): Extract<GearJob, { kind: K }> | null {
  return useSyncExternalStore(
    running.subscribe,
    () => currentGearJob(kind),
    () => null,
  );
}

/** What a job of this kind has to wait for, as a tooltip; undefined when it can start. */
export function useGearBlocked(kind: GearJob["kind"] = "equip"): string | undefined {
  return useSyncExternalStore(
    running.subscribe,
    () => blockedLabel(kind),
    () => undefined,
  );
}

const sameTarget = (a: GearMoveTarget, b: GearMoveTarget) =>
  a.kind === "set"
    ? b.kind === "set" && a.setId === b.setId
    : b.kind === "slot" && a.characterId === b.characterId && a.index === b.index;

/** The running move of this set's or slot's gear, if any. */
export function useGearMove(target: GearMoveTarget): GearMoveJob | null {
  const move = useGearJob("move");
  return move && sameTarget(move.target, target) ? move : null;
}
