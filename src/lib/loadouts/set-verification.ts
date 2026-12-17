import { compileLoadout, disabledModWarnings } from "./compile-loadout";
import { setSlotPolicy, type Problem } from "./apply-policy";
import { resolveLoadout } from "./resolve";
import type { QueryClient } from "@tanstack/react-query";
import type { Armory } from "../armory/fetch";
import type { RefreshResult } from "../armory/use-armory";
import type { InGameLoadoutSlot, InGameLoadoutsResponse } from "../bungie/ingame-loadouts";
import type { Manifest } from "../manifest/load";
import { equippedGearItems } from "./equipped-gear";
import { clockOffsetFor, mintedAfterWrite, rereadInGameSlots, type SlotsRead } from "./ingame-save";
import { classifySlotMatch, type SetSlotPlan } from "./slot-match";

// Epoch timestamps have millisecond resolution. Require a strictly later profile,
// then allow time for a cached profile to catch up before declaring the wear unverified.
const AFTER_EQUIP_MS = 1;
const WEAR_RETRY_DELAYS = [0, 1500, 2000, 3000, 4000];

type Runnable = Exclude<SetSlotPlan, { kind: "blocked" }>;

/** Compare only the original requirements. The optimistic cache is never evidence. */
export function mismatch(plan: Runnable, slot: InGameLoadoutSlot | undefined, armory: Armory, characterId: string, manifest: Manifest): Problem {
  const character = armory.characters.find(c => c.id === characterId);
  if (!slot || !character) return "couldn't read the slot";
  const result = classifySlotMatch({ ...plan, slot, armory, character, manifest });
  if (result.kind === "exact") return;
  if (result.kind === "relabel-only") return "different labels";
  const first = result.differences[0];
  if (first?.kind === "over-energy") return "Armor exceeds its energy capacity";
  if (first?.kind === "incomplete") return "Incomplete socket data";
  if (first?.kind === "plug") {
    const name = first.wanted && manifest.def("DestinyInventoryItemDefinition", first.wanted)?.displayProperties?.name;
    return `${first.item} still differs (${name ?? (first.wanted ? "#" + first.wanted : "clear socket")})`;
  }
  return first && "item" in first ? `couldn't confirm ${first.item}` : "different gear";
}

export function wearing(plan: Runnable, armory: Armory, characterId: string, manifest: Manifest) {
  return wornWarnings(plan, armory, characterId, manifest) !== undefined;
}

/** Undefined means the gear or socket contents differ. Inactive mods still have a verifiable hash. */
function wornWarnings(plan: Runnable, armory: Armory, characterId: string, manifest: Manifest) {
  const character = armory.characters.find(c => c.id === characterId);
  if (!character) return;
  const items = equippedGearItems(character, armory.pieces, armory.weapons ?? []);
  // Resolve against the refreshed pieces, including current mod energy and disabled sockets.
  const resolved = resolveLoadout(plan.saved.loadout, new Map(armory.pieces.map(p => [p.instanceId, p])),
    manifest, new Map(armory.weapons?.map(w => [w.instanceId, w])));
  const compiled = compileLoadout({ saved: plan.saved, resolved, character, owned: armory.pieces,
    weapons: armory.weapons, fashionUnlocks: armory.fashionUnlocks, manifest, policy: setSlotPolicy() });
  const match = classifySlotMatch({ saved: plan.saved, identifiers: plan.identifiers, resolved, compiled,
    wornItems: items, armory, character, manifest });
  if (match.kind === "exact") return disabledModWarnings(compiled, manifest);
}

/** EquipLoadout would also apply optional items and cosmetics without a live guard. */
export function safeWholeSlot(plan: Runnable, armory: Armory, characterId: string) {
  const character = armory.characters.find(c => c.id === characterId);
  return plan.slot.items.every(item => {
    if (!item.itemHash) return false;
    const id = item.itemInstanceId;
    const piece = armory.pieces.find(p => p.instanceId === id);
    if (piece) {
      const shader = piece.cosmeticSockets?.shader;
      return !!shader && (!item.plugs?.[shader.index] || item.plugs[shader.index] === shader.plugHash);
    }
    return armory.weapons?.some(w => w.instanceId === id) ||
      character?.subclassItems.some(s => s.instanceId === id) || character?.artifacts?.some(a => a.instanceId === id);
  });
}

export async function verifySet(
  queryClient: QueryClient, characterId: string, expected: Runnable[], armory: Armory, manifest: Manifest,
  since: number, refresh: () => Promise<RefreshResult>, final?: { plan: Runnable; inGame: SlotsRead; equippedAt: number; profileMint?: number },
) {
  const differences = (data?: InGameLoadoutsResponse) => expected.flatMap(plan => {
    const reason = mismatch(plan, data?.slots.find(s => s.index === plan.index), armory, characterId, manifest);
    return reason ? [{ index: plan.index, reason }] : [];
  });
  const slots = !expected.length ? undefined : rereadInGameSlots(queryClient, characterId, since, data => !differences(data).length);
  const verifyWear = async () => {
    if (!final) return { worn: true };
    // This point follows the last equip response. A cached copy of the initial
    // outfit can otherwise appear to confirm an A → B → A restore.
    const after = Math.max(final.equippedAt + clockOffsetFor(final.inGame), final.profileMint ?? -Infinity);
    for (const delay of WEAR_RETRY_DELAYS) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const result = await refresh().catch(() => undefined);
      if (result?.isSuccess && result.data && !result.data.incomplete &&
          mintedAfterWrite(result.mintedAt, after, 0, AFTER_EQUIP_MS)) {
        const warnings = wornWarnings(final.plan, result.data, characterId, manifest);
        if (warnings) return { worn: true, warnings };
      }
    }
    return { worn: false };
  };
  const [data, wear] = await Promise.all([slots, verifyWear()]);
  return { differences: differences(data), ...wear };
}
