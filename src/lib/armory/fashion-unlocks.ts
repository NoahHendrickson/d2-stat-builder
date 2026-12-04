import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { cosmeticKind, isDefaultCosmetic } from "./cosmetics";
import type { ArmorPiece } from "./normalize";
import { profilePlugSetLists } from "./plug-sets";

/**
 * Every ornament and shader the player has unlocked, from data the profile already has.
 *
 * - **Plug sets** (component 305's `profilePlugSets` / `characterPlugSets`). Ornaments sit
 *   in the universal "transmog" sets, which list every ornament as `enabled` and report
 *   an unlocked one as `canInsert`; shaders report an unlocked one as `enabled`. So the
 *   rule follows each plug's kind, read from the manifest, never from which pieces the
 *   player happens to own (DIM keeps a fixed list of the transmog sets instead).
 * - **Exotic ornaments.** Since universal exotic ornaments, the plug sets list only the
 *   default for them. The one ownership signal is `canInsert` on an exotic piece's own
 *   ornament socket (component 310). Unlocks are account-wide, so any piece will do.
 *
 * Undefined when Bungie sent no plug-set data at all, so a caller can tell "unknown"
 * from "nothing unlocked". The defaults are never in it: they're always available.
 */
export function fashionUnlocksFromProfile(
  profile: Pick<DestinyProfileResponse, "profilePlugSets" | "characterPlugSets" | "itemComponents">,
  manifest: Manifest,
  pieces: readonly ArmorPiece[],
): Set<number> | undefined {
  const sets = profilePlugSetLists(profile);
  if (!sets) return undefined;

  const out = new Set<number>();
  // Plug sets repeat heavily across 3 characters; skip hashes already collected or
  // already known to be non-cosmetic instead of re-reading the manifest for each copy.
  const nonCosmetic = new Set<number>();
  for (const set of sets) {
    for (const plugs of Object.values(set)) {
      for (const p of plugs) {
        const hash = p.plugItemHash;
        if (out.has(hash) || nonCosmetic.has(hash) || isDefaultCosmetic(hash)) continue;
        if (!p.canInsert && !p.enabled) continue;
        const kind = cosmeticKind(manifest, hash);
        if (!kind) {
          nonCosmetic.add(hash);
          continue;
        }
        if (kind === "ornament" ? p.canInsert : p.enabled) out.add(hash);
      }
    }
  }

  const reusable = profile.itemComponents?.reusablePlugs?.data;
  for (const piece of pieces) {
    const socket = piece.cosmeticSockets?.ornament;
    if (!piece.isExotic || !socket) continue;
    for (const p of reusable?.[piece.instanceId]?.plugs?.[socket.index] ?? []) {
      const hash = p.plugItemHash;
      if (!p.canInsert || out.has(hash) || nonCosmetic.has(hash) || isDefaultCosmetic(hash)) continue;
      const kind = cosmeticKind(manifest, hash);
      if (!kind) nonCosmetic.add(hash);
      else if (kind === "ornament") out.add(hash);
    }
  }
  return out;
}
