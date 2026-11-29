import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import type { Manifest } from "@/lib/manifest/load";
import { fashionKind, isDefaultFashion } from "@/lib/loadouts/fashion";
import type { ArmorPiece } from "./normalize";

/**
 * Every ornament and shader the player has unlocked, from data the profile already has.
 *
 * - **Plug sets** (component 305's `profilePlugSets` / `characterPlugSets`). A plug set
 *   that is an armor piece's ornament socket list (the universal "transmog" sets) reports
 *   an unlocked ornament as `canInsert`; every other set, shaders included, as `enabled`.
 *   DIM keeps a fixed list of those sets; here they're read off the player's own armor.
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
  const sets = [
    profile.profilePlugSets?.data,
    ...Object.values(profile.characterPlugSets?.data ?? {}),
  ];
  if (sets.every((s) => !s)) return undefined;

  const ornamentSets = new Set<number>();
  for (const piece of pieces) {
    const plugSetHash = piece.cosmeticSockets?.ornament?.plugSetHash;
    if (plugSetHash) ornamentSets.add(plugSetHash);
  }

  const out = new Set<number>();
  for (const set of sets) {
    for (const [key, plugs] of Object.entries(set?.plugs ?? {})) {
      const byCanInsert = ornamentSets.has(Number(key));
      for (const p of plugs) {
        if (isDefaultFashion(p.plugItemHash)) continue;
        if (!(byCanInsert ? p.canInsert : p.enabled)) continue;
        if (fashionKind(manifest, p.plugItemHash)) out.add(p.plugItemHash);
      }
    }
  }

  const reusable = profile.itemComponents?.reusablePlugs?.data;
  for (const piece of pieces) {
    const socket = piece.cosmeticSockets?.ornament;
    if (!piece.isExotic || !socket) continue;
    for (const p of reusable?.[piece.instanceId]?.plugs?.[socket.index] ?? []) {
      if (p.canInsert && !isDefaultFashion(p.plugItemHash)) out.add(p.plugItemHash);
    }
  }
  return out;
}
