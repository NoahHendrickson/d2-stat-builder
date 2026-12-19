import type { ApplyStreamEvent, PlugRequest } from "@/lib/bungie/equip-server";

/**
 * "staged": on the character, waiting for the other gear before it's equipped.
 * "skipped": never ran, because the apply was cancelled or (fashion) the socket was kept.
 */
export type ApplyStepStatus = "pending" | "active" | "staged" | "ok" | "fail" | "skipped";

export interface ApplyStep {
  id: string;
  name: string;
  icon?: string;
  watermark?: string;
  gearTier?: number;
  masterworked?: boolean;
  status: ApplyStepStatus;
  message?: string;
}

export interface ApplyProgressState {
  session: number;
  name: string;
  /** "move": gear is only being moved to the character (gear-move.ts). */
  action: "apply" | "move";
  /** Short live status shown once plugs finish (e.g. "Saving to slot 3…"). */
  phase?: string;
  /** True once the server has sent `plugs-planned` (or there were no plug targets); gates ETA. */
  planned?: boolean;
  /** True when the server will snapshot an in-game slot at the end (included in ETA). */
  hasSnapshot?: boolean;
  /** Observed plug insert timing for live ETA estimation. */
  plugTiming?: { samples: number; avgMs: number; activeStartedAt?: number };
  steps: ApplyStep[];
  /** Shown once it's finished: what was left out, and why. */
  notes: string[];
  finished?: "ok" | "partial" | "fail" | "cancelled";
  /** The apply can be stopped (it registered a cancel handler). */
  cancellable?: boolean;
  /** Cancel was pressed; waiting for the server to stop. */
  cancelling?: boolean;
}

export function itemStepId(instanceId: string) {
  return `item:${instanceId}`;
}

export function plugStepId(plug: Pick<PlugRequest, "itemInstanceId" | "socketIndex" | "plugItemHash">) {
  return `plug:${plug.itemInstanceId}:${plug.socketIndex}:${plug.plugItemHash}`;
}

/**
 * Swap the plug steps for `plugSteps`, keeping every equip step where it is. The client
 * shows its own guess at the plugs until the server, having read the items' live
 * sockets, says what it will actually insert (`plugs-planned`).
 */
export function withPlugSteps(steps: ApplyStep[], plugSteps: ApplyStep[]): ApplyStep[] {
  return [...steps.filter((s) => !s.id.startsWith("plug:")), ...plugSteps];
}

/**
 * A plan that changed while running: take out `dropped`, and put `added` in front of the
 * plugs still waiting, where they'll run. A step that's back (a mod that was knocked off)
 * moves there too.
 */
export function withReplannedSteps(
  steps: ApplyStep[],
  dropped: readonly string[],
  added: readonly ApplyStep[],
): ApplyStep[] {
  const gone = new Set([...dropped, ...added.map((s) => s.id)]);
  const kept = steps.filter((s) => !gone.has(s.id));
  const next = kept.findIndex((s) => s.id.startsWith("plug:") && s.status === "pending");
  return next < 0 ? [...kept, ...added] : [...kept.slice(0, next), ...added, ...kept.slice(next)];
}

function patchStep(steps: ApplyStep[], id: string, patch: Partial<ApplyStep>): ApplyStep[] {
  return steps.map((s) => (s.id === id ? { ...s, ...patch } : s));
}

function unsettled(step: ApplyStep) {
  return step.status === "pending" || step.status === "active" || step.status === "staged";
}

/** Apply one stream event to the step list. Unknown events leave the list unchanged. */
export function applyStreamEvent(steps: ApplyStep[], event: ApplyStreamEvent): ApplyStep[] {
  switch (event.type) {
    case "item-start":
      return patchStep(steps, itemStepId(event.itemInstanceId), { status: "active" });
    case "item-staged":
      return patchStep(steps, itemStepId(event.itemInstanceId), { status: "staged" });
    case "item":
      return patchStep(steps, itemStepId(event.result.itemInstanceId), {
        status: event.result.ok ? "ok" : "fail",
        message: event.result.message,
      });
    case "plug-start":
      return patchStep(steps, plugStepId(event.plug), { status: "active" });
    case "plug":
      return patchStep(steps, plugStepId(event.result), {
        status: event.result.ok ? "ok" : "fail",
        message: event.result.message,
      });
    case "cancelled":
      return steps.map((s) =>
        unsettled(s) ? { ...s, status: "skipped" as const } : s,
      );
    case "error":
      return steps.map((s) =>
        s.status === "ok" || s.status === "fail"
          ? s
          : { ...s, status: "fail" as const, message: event.error },
      );
    default:
      return steps;
  }
}

export async function* readNdjsonLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "").trim();
        buf = buf.slice(idx + 1);
        if (line) yield line;
        idx = buf.indexOf("\n");
      }
    }
    const last = buf.replace(/\r$/, "").trim();
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

export function parseApplyStreamEvent(line: string): ApplyStreamEvent | null {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object" || !("type" in value)) return null;
    const type = (value as { type: unknown }).type;
    if (typeof type !== "string") return null;
    return value as ApplyStreamEvent;
  } catch {
    return null;
  }
}

/** Production average for one insert (December 2026), counted as 3 samples so one answer doesn't swing it. */
const PLUG_TIMING_PRIOR = { samples: 3, avgMs: 4000 };
/** Faster than Bungie ever answers: the server skipped the insert, so it says nothing about the rest. */
const SKIPPED_PLUG_MS = 100;
const MIN_PLUG_SAMPLE_MS = 520;
const MAX_PLUG_SAMPLE_MS = 12_000;
const DEFAULT_ITEM_MS = 400;
const SNAPSHOT_ESTIMATE_MS = 1500;

/**
 * Estimate remaining milliseconds for an in-progress apply from its pending steps and
 * observed plug insert durations, less the time the running insert has taken by `now`.
 * Returns 0 for moves (sequential per-item server requests
 * aren't plug-timed), before `plugs-planned` replaces guessed plugs, during a post-plug
 * phase, or once finished.
 */
export function estimateRemainingMs(
  state: Pick<
    ApplyProgressState,
    "action" | "steps" | "finished" | "phase" | "planned" | "hasSnapshot" | "plugTiming"
  >,
  now?: number,
): number {
  if (state.action === "move" || state.finished || state.phase || !state.planned) return 0;
  const avgPlugMs = (state.plugTiming ?? PLUG_TIMING_PRIOR).avgMs;
  let pendingItems = 0;
  let pendingPlugs = 0;
  for (const step of state.steps) {
    if (!unsettled(step)) continue;
    if (step.id.startsWith("plug:")) pendingPlugs++;
    else pendingItems++;
  }
  const snapshotMs = state.hasSnapshot ? SNAPSHOT_ESTIMATE_MS : 0;
  const startedAt = state.plugTiming?.activeStartedAt;
  // Freeing a mod's old socket has no step of its own, so there's nothing to take its time off.
  const elapsedMs = now === undefined || startedAt === undefined || pendingPlugs === 0
    ? 0
    : Math.min(avgPlugMs, Math.max(0, now - startedAt));
  return Math.round(pendingItems * DEFAULT_ITEM_MS + pendingPlugs * avgPlugMs - elapsedMs + snapshotMs);
}

/** What an apply is doing while it waits on Bungie's reads and no step is running, if it is. */
export function checkingLabel(
  state: Pick<ApplyProgressState, "action" | "steps" | "finished" | "planned">,
): string | undefined {
  if (state.action === "move" || state.finished || state.planned) return undefined;
  if (state.steps.some((s) => s.status === "active")) return undefined;
  return state.steps.some((s) => s.id.startsWith("item:") && unsettled(s))
    ? "Checking your gear"
    : "Checking your mods";
}

/** Format a remaining-time estimate for the card header, omitting sub-2s noise. */
export function formatEta(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 1500) return null;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `~${totalSeconds}s left`;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return secs === 0 ? `~${mins}m left` : `~${mins}m ${secs}s left`;
}

export function finishKind(steps: ApplyStep[]): "ok" | "partial" | "fail" {
  const failed = steps.some((s) => s.status === "fail");
  const ok = steps.some((s) => s.status === "ok");
  if (failed && ok) return "partial";
  if (failed) return "fail";
  return "ok";
}

type Listener = () => void;

let snapshot: ApplyProgressState | null = null;
let session = 0;
/** The running apply's cancel request, keyed to its session so a stale one can't fire. */
let cancelHandler: { session: number; cancel: () => Promise<void> } | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

export function getApplyProgress() {
  return snapshot;
}

export function subscribeApplyProgress(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissApplyProgress() {
  session += 1;
  snapshot = null;
  cancelHandler = null;
  emit();
}

export function beginApplyProgress(
  init: Omit<ApplyProgressState, "session" | "finished" | "cancellable" | "cancelling" | "phase" | "plugTiming">,
  cancel?: () => Promise<void>,
): number {
  session += 1;
  snapshot = { ...init, session, cancellable: !!cancel };
  cancelHandler = cancel ? { session, cancel } : null;
  emit();
  return session;
}

/**
 * Ask the running apply to stop. The card shows "Cancelling" until the stream reports
 * the stop (or the apply finishes first); a failed request re-arms the button.
 */
export async function cancelApplyProgress() {
  const handler = cancelHandler;
  if (!snapshot || snapshot.finished || snapshot.cancelling) return;
  if (!handler || handler.session !== snapshot.session) return;
  snapshot = { ...snapshot, cancelling: true };
  emit();
  try {
    await handler.cancel();
  } catch (err) {
    if (snapshot?.session === handler.session && !snapshot.finished) {
      snapshot = { ...snapshot, cancelling: false };
      emit();
    }
    throw err;
  }
}

export function patchApplyProgress(id: number, event: ApplyStreamEvent, now: number = Date.now()) {
  if (snapshot?.session !== id) return;
  let phase = snapshot.phase;
  if (event.type === "snapshot-start") {
    phase = `Saving to slot ${event.loadoutIndex + 1}…`;
  } else if (event.type === "done" || event.type === "cancelled" || event.type === "error") {
    phase = undefined;
  }
  let plugTiming = snapshot.plugTiming;
  if (event.type === "plug-start") {
    plugTiming = { ...(plugTiming ?? PLUG_TIMING_PRIOR), activeStartedAt: now };
  } else if (event.type === "plug" && plugTiming?.activeStartedAt !== undefined) {
    const { samples, avgMs, activeStartedAt } = plugTiming;
    const elapsed = now - activeStartedAt;
    const sample = Math.min(MAX_PLUG_SAMPLE_MS, Math.max(MIN_PLUG_SAMPLE_MS, elapsed));
    plugTiming = elapsed < SKIPPED_PLUG_MS
      ? { samples, avgMs }
      : { samples: samples + 1, avgMs: (avgMs * samples + sample) / (samples + 1) };
  }
  snapshot = { ...snapshot, steps: applyStreamEvent(snapshot.steps, event), phase, plugTiming };
  emit();
}

/** A failed move can change which of the remaining items fit. */
export function replacePendingMoves(id: number, pending: ApplyStep[]) {
  if (snapshot?.session !== id || snapshot.action !== "move") return;
  snapshot = { ...snapshot, steps: [...snapshot.steps.filter(s => s.status !== "pending"), ...pending] };
  emit();
}

export function replaceApplyPlugSteps(id: number, plugSteps: ApplyStep[]) {
  if (snapshot?.session !== id) return;
  snapshot = { ...snapshot, planned: true, steps: withPlugSteps(snapshot.steps, plugSteps) };
  emit();
}

export function replanApplyPlugSteps(id: number, dropped: readonly string[], added: readonly ApplyStep[]) {
  if (snapshot?.session !== id) return;
  snapshot = { ...snapshot, steps: withReplannedSteps(snapshot.steps, dropped, added) };
  emit();
}

/** `notes` replaces the ones it began with, for a run that only knows them at the end. */
export function finishApplyProgress(
  id: number,
  finished: ApplyProgressState["finished"],
  notes?: string[],
) {
  if (snapshot?.session !== id) return;
  snapshot = {
    ...snapshot,
    finished,
    phase: undefined,
    cancelling: false,
    notes: notes ?? snapshot.notes,
  };
  if (cancelHandler?.session === id) cancelHandler = null;
  emit();
}
