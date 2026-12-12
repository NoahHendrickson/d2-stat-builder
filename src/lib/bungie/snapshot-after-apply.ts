import type { HttpClient } from "bungie-api-ts/http";
import { snapshotLoadout, type BungieMembershipType } from "bungie-api-ts/destiny2";
import { sleep } from "../sleep";
import { ApplyCancelledError, type ItemResult, type PlugResult } from "./equip-server";
import { BungieHttpError } from "./http";
import {
  isFullyApplied,
  LOADOUT_ACTION_GAP_MS,
  LOADOUT_REAUTH_MESSAGE,
  type SlotActionResult,
  type SnapshotRequest,
} from "./ingame-loadouts";
import { withThrottleRetry } from "./throttle";

/**
 * Time needed for the 1 s pre-snapshot gap plus up to 3 SnapshotLoadout attempts with two
 * 5 s throttle waits. If less than this remains before Vercel kills the stream, skip the
 * server-side snapshot so `done` still lands and the client fallback can snapshot instead.
 */
export const SNAPSHOT_BUDGET_MS = 20_000;

/**
 * Optionally snapshot the character's worn gear into `snapshot` once an apply finishes.
 * Skips when not requested, not fully applied, the client stream is closed (so a dropped
 * connection can't race with the next slot), or the time budget is nearly exhausted.
 * Throws `ApplyCancelledError` if the apply was cancelled during the pre-snapshot wait.
 */
export async function snapshotAfterApply({
  http,
  membershipType,
  snapshot,
  equip,
  plugs,
  isClosed,
  confirmStop,
  remainingMs,
  onStart,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  snapshot: SnapshotRequest | undefined;
  equip: readonly ItemResult[];
  plugs: readonly PlugResult[];
  isClosed: () => boolean;
  confirmStop: () => Promise<boolean>;
  remainingMs: () => number;
  onStart?: () => void;
}): Promise<SlotActionResult | undefined> {
  if (!snapshot || isClosed() || !isFullyApplied({ equip, plugs })) return undefined;
  if (remainingMs() < SNAPSHOT_BUDGET_MS) return undefined;

  onStart?.();
  await sleep(LOADOUT_ACTION_GAP_MS);
  if (isClosed()) return undefined;
  if (await confirmStop()) throw new ApplyCancelledError();
  if (remainingMs() < SNAPSHOT_BUDGET_MS - LOADOUT_ACTION_GAP_MS) return undefined;

  try {
    let attempt = 0;
    let started = Date.now();
    await withThrottleRetry(async () => {
      if (attempt++ && (isClosed() || await confirmStop())) throw new ApplyCancelledError();
      if (remainingMs() < 1000) throw new Error("Out of time to save this slot");
      started = Date.now();
      return snapshotLoadout(http, { ...snapshot, membershipType });
    });
    const elapsedMs = Date.now() - started;
    return { ok: true, ...(elapsedMs ? { elapsedMs } : {}) };
  } catch (err) {
    if (err instanceof ApplyCancelledError) throw err;
    if (err instanceof BungieHttpError && err.status === 401) {
      return { ok: false, error: LOADOUT_REAUTH_MESSAGE, reauth: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Bungie request failed",
      reauth: false,
      ...(!(err instanceof BungieHttpError) || err.status >= 500 ? { unknown: true } : {}),
    };
  }
}
