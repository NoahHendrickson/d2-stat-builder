import { sleep } from "../sleep";
import type { Armory } from "./fetch";
import type { RefreshResult } from "./use-armory";

/** Tries at re-reading the profile until Bungie serves one taken after `since`. */
const FRESH_PROFILE_TRIES = 3;
const FRESH_PROFILE_WAIT_MS = 1500;
/** Bungie's clock and ours needn't agree to the second. */
const CLOCK_SLACK_MS = 2000;

export interface ProfileRead {
  data: Armory;
  receivedAt: number;
  mintedAt?: number;
}

/** Only a successful refetch counts. A failed one can still return cached data. */
export async function readProfileOnce(refresh: () => Promise<RefreshResult>): Promise<ProfileRead | undefined> {
  const result = await refresh().catch(() => undefined);
  if (result?.isSuccess && result.data) {
    return { data: result.data, receivedAt: Date.now(), mintedAt: result.mintedAt };
  }
}

/**
 * Re-read the profile from Bungie before acting on gear: the page's copy can be minutes
 * old. Bungie can serve a cached profile for a few seconds after gear moves, so with a
 * `since` (epoch ms) it waits briefly for one minted after then; 0 takes the first read.
 * Resolves to the newest armory read, or undefined when every read failed (a failed
 * refetch's cached data doesn't count).
 */
export async function rereadProfileResult(
  refresh: () => Promise<RefreshResult>,
  since: number,
) {
  let latest: ProfileRead | undefined;
  for (let i = 0; i < FRESH_PROFILE_TRIES; i++) {
    const result = await readProfileOnce(refresh);
    if (result) {
      latest = result;
      if ((result.mintedAt ?? NaN) >= since - CLOCK_SLACK_MS) return latest;
    }
    if (i < FRESH_PROFILE_TRIES - 1) await sleep(FRESH_PROFILE_WAIT_MS);
  }
  return latest;
}

export async function rereadProfile(refresh: () => Promise<RefreshResult>, since: number) {
  return (await rereadProfileResult(refresh, since))?.data;
}

/** rereadProfile's armory, or `fallback` when every read failed. */
export async function freshArmory(
  refresh: () => Promise<RefreshResult>,
  since: number,
  fallback: Armory,
): Promise<Armory> {
  return (await rereadProfile(refresh, since)) ?? fallback;
}
