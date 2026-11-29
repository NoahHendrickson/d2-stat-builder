// Plugs Bungie won't let a free insert replace: `destiny2CoreSettings.
// insertPlugFreeProtectedPlugItemHashes` from GET /Settings. Today that's the Cobalt Clash
// shader and a few old armor and weapon mods; replacing one would lose it for good.
// Fashion leaves a socket that holds one alone (DIM does the same).
import type { HttpClient } from "bungie-api-ts/http";
import { getCommonSettings } from "bungie-api-ts/core";

/** The list as of 2026-11-29, used until (or if) Bungie's own copy can't be read. */
export const KNOWN_PROTECTED_PLUGS: readonly number[] = [
  2527938402, // Riven's Curse
  3300281544, // Riven's Curse
  3255036626, // Transcendent Blessing
  369171376, // Transcendent Blessing
  1643912408, // Sweaty Confetti
  3110332187, // Cobalt Clash (shader)
];

/** Bungie changes this list rarely; one read per server instance per few hours is plenty. */
const TTL_MS = 6 * 60 * 60_000;
/** After a failed read, the known list stands in this long before Bungie is asked again. */
const RETRY_AFTER_MS = 60_000;
/** A settings read never holds up an apply for long. */
const TIMEOUT_MS = 3000;

let cached: { until: number; plugs: ReadonlySet<number> } | undefined;

/** Bungie's protected plug hashes, cached; the known list when the read fails. */
export async function protectedPlugHashes(
  http: HttpClient,
  now: number = Date.now(),
): Promise<ReadonlySet<number>> {
  if (cached && now < cached.until) return cached.plugs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      getCommonSettings(http),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
      }),
    ]);
    const list = res?.Response?.destiny2CoreSettings?.insertPlugFreeProtectedPlugItemHashes;
    if (Array.isArray(list)) {
      cached = { until: now + TTL_MS, plugs: new Set([...KNOWN_PROTECTED_PLUGS, ...list]) };
      return cached.plugs;
    }
  } catch {
    // Fall through to the known list.
  } finally {
    clearTimeout(timer);
  }
  // Remembered briefly, so an outage doesn't cost every apply the full timeout.
  cached = { until: now + RETRY_AFTER_MS, plugs: new Set(KNOWN_PROTECTED_PLUGS) };
  return cached.plugs;
}

/** For tests. */
export function resetProtectedPlugCache() {
  cached = undefined;
}
