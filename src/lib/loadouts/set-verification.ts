import type { QueryClient } from "@tanstack/react-query";
import type { Armory } from "../armory/fetch";
import type { RefreshResult } from "../armory/use-armory";
import type { InGameLoadoutSlot, InGameLoadoutsResponse } from "../bungie/ingame-loadouts";
import type { Manifest } from "../manifest/load";
import { equippedGearItems } from "./equipped-gear";
import { clockOffsetFor, rereadInGameSlots } from "./ingame-save";
import { classifySlotMatch, type SetSlotPlan } from "./slot-match";

type Runnable = Exclude<SetSlotPlan, { kind: "blocked" }>;

/** Compare only the original requirements. The optimistic cache is never evidence. */
export function mismatch(plan: Runnable, slot: InGameLoadoutSlot | undefined, armory: Armory, characterId: string, manifest: Manifest) {
  const character = armory.characters.find(c => c.id === characterId);
  if (!slot || !character) return "couldn't read the slot";
  const result = classifySlotMatch({ ...plan, slot, armory, character, manifest });
  if (result.kind === "exact") return;
  if (result.kind === "relabel-only") return "different labels";
  const first = result.differences[0];
  if (first?.kind === "problem") return first.reason;
  if (first?.kind === "plug") {
    const name = first.wanted && manifest.def("DestinyInventoryItemDefinition", first.wanted)?.displayProperties?.name;
    return `${first.item} still differs (${name ?? (first.wanted ? "#" + first.wanted : "clear socket")})`;
  }
  return first && "item" in first ? `couldn't confirm ${first.item}` : "different gear";
}

export function wearing(plan: Runnable, armory: Armory, characterId: string, manifest: Manifest) {
  const character = armory.characters.find(c => c.id === characterId);
  if (!character) return false;
  for (const p of armory.pieces) {
    if (p.characterId !== characterId || p.location !== "equipped") continue;
    if (p.armorSockets?.some(s => s.disabled && s.plugHash && plan.saved.loadout.parameters.mods.includes(s.plugHash))) return false;
  }
  const items = equippedGearItems(character, armory.pieces, armory.weapons ?? []);
  return !mismatch(plan, { ...plan.slot, ...plan.identifiers, empty: false, items }, armory, characterId, manifest);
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
  since: number, refresh: () => Promise<RefreshResult>, final?: { plan: Runnable; inGame: InGameLoadoutsResponse; receivedAt: number },
) {
  const differences = (data?: InGameLoadoutsResponse) => expected.flatMap(plan => {
    const reason = mismatch(plan, data?.slots.find(s => s.index === plan.index), armory, characterId, manifest);
    return reason ? [{ index: plan.index, reason }] : [];
  });
  const slots = !expected.length ? undefined : rereadInGameSlots(queryClient, characterId, since, data => !differences(data).length);
  const verifyWear = async () => {
    if (!final) return true;
    // This point follows the last equip response. A cached copy of the initial
    // outfit can otherwise appear to confirm an A → B → A restore.
    const after = Date.now() + clockOffsetFor(final.inGame, final.receivedAt);
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 1500));
      const result = await refresh().catch(() => undefined);
      if (result?.isSuccess && result.data && !result.data.incomplete &&
          (result.mintedAt ?? NaN) > after && wearing(final.plan, result.data, characterId, manifest)) return true;
    }
    return false;
  };
  const [data, worn] = await Promise.all([slots, verifyWear()]);
  return { differences: differences(data), worn };
}
