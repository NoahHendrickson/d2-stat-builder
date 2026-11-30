// Plug sets: the manifest's lists of what fits a socket, and the profile's per-player
// copies of them (which plugs are unlocked). Runtime imports are relative so the module
// runs under vitest.
import type { DestinyItemPlug, DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "../manifest/load";
import { memoByManifest } from "../manifest/memo";

const EMPTY: ReadonlySet<number> = new Set();
const byManifest = memoByManifest(() => new Map<number, ReadonlySet<number>>());

/**
 * Plug hashes a plug set lists (everything, including the empty plug). Memoized per
 * manifest: the sets never change within a session, and a shared set is never mutated.
 */
export function plugSetHashes(manifest: Manifest, plugSetHash: number | undefined): ReadonlySet<number> {
  if (!plugSetHash) return EMPTY;
  const cache = byManifest(manifest);
  let set = cache.get(plugSetHash);
  if (!set) {
    const items = manifest.def("DestinyPlugSetDefinition", plugSetHash)?.reusablePlugItems ?? [];
    set = new Set(items.map((p) => p.plugItemHash));
    cache.set(plugSetHash, set);
  }
  return set;
}

/**
 * The profile's plug sets, account-wide and per character, as one list of
 * `plugSetHash → plugs` records. Undefined when Bungie sent none at all, so a caller can
 * tell "unknown" from "nothing unlocked".
 */
export function profilePlugSetLists(
  profile: Pick<DestinyProfileResponse, "profilePlugSets" | "characterPlugSets">,
): Record<number, DestinyItemPlug[]>[] | undefined {
  const sets = [
    profile.profilePlugSets?.data,
    ...Object.values(profile.characterPlugSets?.data ?? {}),
  ];
  if (sets.every((s) => !s)) return undefined;
  return sets.map((s) => s?.plugs ?? {});
}
