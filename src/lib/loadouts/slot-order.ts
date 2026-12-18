// Order the slots an activity set has to apply by replaying real socket state with
// `planFromLive`: loadouts sharing armor, subclass, or artifact setups run back-to-back,
// minimizing slow InsertSocketPlugFree calls. Keeps plain slot order whenever replay isn't
// strictly cheaper. Reorder only when inherited gear is preserved.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { Armory, ArmoryCharacter } from "../armory/fetch";
import { ARMOR_SLOTS } from "../armory/stats";
import { NO_PROTECTED_PLUGS, planFromLive, socketInactive, type ApplyTargets, type LiveItem, type LiveSocket } from "./apply-targets";
import type { ResolvedLoadout } from "./resolve";
import type { ModPlacement } from "./types";

/** Relative cost weights (approx. 0.1 s units under busy Bungie: ~2.0 s/plug, ~0.4 s/gear swap). */
const PLUG_WEIGHT = 20;
const GEAR_WEIGHT = 4;

export interface SlotReplayState {
  gearIds: ReadonlySet<string>;
  live: ReadonlyMap<string, LiveItem>;
}

export interface OrderableSlot<T> {
  item: T;
  targets: ApplyTargets;
  gearIds: ReadonlySet<string>;
}

function cloneState(state: SlotReplayState): { gearIds: Set<string>; live: Map<string, LiveItem> } {
  const live = new Map<string, LiveItem>();
  for (const [id, item] of state.live) {
    live.set(id, {
      sockets: item.sockets.map((s) => ({ ...s })),
      worn: item.worn,
      ...(item.energy ? { energy: { ...item.energy } } : {}),
    });
  }
  return { gearIds: new Set(state.gearIds), live };
}

function sparseSockets(entries: Iterable<[number, number]>): LiveSocket[] {
  const list = [...entries];
  if (list.length === 0) return [];
  const max = Math.max(...list.map(([i]) => i));
  const sockets: LiveSocket[] = Array.from({ length: max + 1 }, () => ({}));
  for (const [i, plugHash] of list) {
    sockets[i] = { plugHash, isVisible: true, isEnabled: true };
  }
  return sockets;
}

/** Build the starting `SlotReplayState` from what `character` currently has equipped and socketed. */
export function initialSlotState(armory: Armory, character: ArmoryCharacter): SlotReplayState {
  const gearIds = new Set<string>();
  const live = new Map<string, LiveItem>();

  for (const p of armory.pieces) {
    if (p.location === "equipped" && p.characterId === character.id) gearIds.add(p.instanceId);
    const entries: [number, number][] = [];
    for (const s of p.armorSockets ?? []) {
      if (s.plugHash !== undefined) entries.push([s.index, s.plugHash]);
    }
    if (p.cosmeticSockets?.ornament?.plugHash !== undefined) {
      entries.push([p.cosmeticSockets.ornament.index, p.cosmeticSockets.ornament.plugHash]);
    }
    if (p.cosmeticSockets?.shader?.plugHash !== undefined) {
      entries.push([p.cosmeticSockets.shader.index, p.cosmeticSockets.shader.plugHash]);
    }
    const sockets = sparseSockets(entries);
    for (const s of p.armorSockets ?? []) {
      if (s.disabled) sockets[s.index] = { plugHash: s.plugHash, isEnabled: false };
    }
    live.set(p.instanceId, {
      sockets,
      worn: true,
      ...(p.energy ? { energy: { ...p.energy } } : {}),
    });
  }
  for (const w of armory.weapons ?? []) {
    if (w.location === "equipped" && w.characterId === character.id) gearIds.add(w.instanceId);
  }
  for (const sc of character.subclassItems) {
    if (sc.equipped) gearIds.add(sc.instanceId);
    const entries: [number, number][] = [];
    for (const group of [sc.abilitySockets, sc.aspectSockets, sc.fragmentSockets]) {
      for (const [k, v] of Object.entries(group)) entries.push([Number(k), v]);
    }
    live.set(sc.instanceId, { sockets: sparseSockets(entries), worn: true });
  }
  for (const art of character.artifacts ?? []) {
    if (art.equipped) gearIds.add(art.instanceId);
    const entries = Object.entries(art.perks).map(([k, v]) => [Number(k), v] as [number, number]);
    live.set(art.instanceId, { sockets: sparseSockets(entries), worn: true });
  }
  return { gearIds, live };
}

/**
 * Score applying `entry` onto `state` using the real `planFromLive` differ. When `mutate`
 * is true, also replays every planned plug and gear swap onto `state` so later slots see
 * the exact sockets left behind on shared items.
 */
function applyStepCost(
  state: { gearIds: Set<string>; live: Map<string, LiveItem> },
  entry: Pick<OrderableSlot<unknown>, "targets" | "gearIds">,
  mutate: boolean,
) {
  const plan = planFromLive(entry.targets, (id) => state.live.get(id), NO_PROTECTED_PLUGS);
  let swaps = 0;
  for (const id of entry.gearIds) {
    if (!state.gearIds.has(id)) swaps++;
  }
  // Check before replaying clears. A moved mod can hit a copy limit or be
  // refitted elsewhere, and clearing an artifact perk can change inherited state.
  const uncertain = !!(plan.kept.length || plan.overEnergy.length || plan.plugs.some(p =>
    (p.kind === "artifact" && p.clear) ||
    (p.kind === "armor" && !p.clear && state.live.get(p.itemInstanceId)?.sockets.some(
      (socket, index) => index !== p.socketIndex && socket.plugHash === p.plugItemHash,
    ))
  ));
  if (mutate) {
    for (const plug of plan.plugs) {
      let item = state.live.get(plug.itemInstanceId);
      if (!item) {
        item = { sockets: [], worn: true };
        state.live.set(plug.itemInstanceId, item);
      }
      const prevHash = item.sockets[plug.socketIndex]?.plugHash ?? 0;
      while (item.sockets.length <= plug.socketIndex) item.sockets.push({});
      item.sockets[plug.socketIndex] = { plugHash: plug.plugItemHash, isVisible: true, isEnabled: true };
      if (item.energy && plug.kind === "armor") {
        const delta = (entry.targets.costs[plug.plugItemHash] ?? 0) - (entry.targets.costs[prevHash] ?? 0);
        item.energy.used = Math.max(0, Math.min(item.energy.capacity, item.energy.used + delta));
      }
    }
    state.gearIds = new Set(entry.gearIds);
  }
  const plugs = plan.plugs.length;
  return { plugs, swaps, uncertain, cost: plugs * PLUG_WEIGHT + swaps * GEAR_WEIGHT };
}

function replayTotalCost<T>(
  entries: readonly OrderableSlot<T>[],
  order: readonly number[],
  initial: SlotReplayState,
) {
  const state = cloneState(initial);
  let cost = 0, plugs = 0, swaps = 0;
  for (const idx of order) {
    const step = applyStepCost(state, entries[idx], true);
    if (step.uncertain) return;
    cost += step.cost;
    plugs += step.plugs;
    swaps += step.swaps;
  }
  return { cost, plugs, swaps };
}

/** One pass bounds work to 36 trials for ten slots. A pair needs two
 * candidates before the final apply, even when a matched slot follows it. */
function improveOrder<T>(entries: readonly OrderableSlot<T>[], order: number[], initial: SlotReplayState,
  baseline: NonNullable<ReturnType<typeof replayTotalCost>>) {
  if (order.length < 3 || order.length > 10 || !baseline.plugs) return order;
  const lastUses = (indices: number[]) => {
    const uses = new Map<string, number>();
    for (const i of indices) {
      for (const target of entries[i].targets.items) uses.set(target.itemInstanceId, i);
    }
    return uses;
  };
  // Preserve the last use of gear put away before the final apply, too.
  const finalUses = [...lastUses(order)];
  let best = order;
  let bestCost = baseline.cost;
  for (let a = 0; a < order.length - 2; a++) {
    for (let b = a + 1; b < order.length - 1; b++) {
      const trial = [...order];
      [trial[a], trial[b]] = [trial[b], trial[a]];
      const trialLast = lastUses(trial);
      if (finalUses.some(([id, i]) => trialLast.get(id) !== i)) continue;
      const score = replayTotalCost(entries, trial, initial);
      if (score && score.swaps <= baseline.swaps && score.plugs < baseline.plugs && score.cost < bestCost) {
        best = trial;
        bestCost = score.cost;
      }
    }
  }
  return best;
}

function sameManagedSockets(entries: readonly OrderableSlot<unknown>[]): boolean {
  // An omitted cosmetic, zero-cost mod or perk inherits the previous version
  // of the same item. Reorder only if all uses control the same sockets.
  const managed = new Map<string, string>();
  for (const { gearIds, targets } of entries) {
    for (const id of gearIds) {
      const scope = targets.items.filter(t => t.itemInstanceId === id).flatMap(t =>
        t.kind === "subclass"
          ? t.groups.map(g => [g.start, g.count, g.clearUnused, ...(!g.clearUnused && g.desired.length < g.count ? g.desired : [])].join("/"))
          : t.sockets.flatMap(s => s.plug === undefined ? [] : [String(s.index)])
      ).sort().join(",");
      if (managed.has(id) && managed.get(id) !== scope) return false;
      managed.set(id, scope);
    }
  }
  return true;
}

/**
 * A fully specified build includes all 3 weapon slots,
 * a subclass owned by `character`, and an artifact owned by `character` — otherwise
 * snapshots capture whatever unset gear the previous slot left equipped.
 */
export function canSafelyReorder(
  resolved: readonly ResolvedLoadout[],
  character: ArmoryCharacter,
): boolean {
  return resolved.every((r) => {
    const weaponSlots = new Set(r.weapons.flatMap((w) => (w.weapon ? [w.weapon.slot] : [])));
    if (weaponSlots.size < 3) return false;
    const hasSubclass =
      !!r.subclass && character.subclassItems.some((s) => s.itemHash === r.subclass!.itemHash);
    if (!hasSubclass) return false;
    const hasArtifact =
      !!r.artifact && (character.artifacts ?? []).some((a) => a.itemHash === r.artifact!.itemHash);
    return hasArtifact;
  });
}

/** Fully specified builds can run freely. Armor-only builds must share the
 * same pieces and fixed mod positions so replay survives each recompile. */
export function reorderPolicy(
  slots: readonly (OrderableSlot<unknown> & { resolved: ResolvedLoadout; pins?: ModPlacement })[],
  character: ArmoryCharacter,
  { rotation, applyLast, fashionUnlocks }: { rotation: boolean; applyLast: boolean; fashionUnlocks?: Armory["fashionUnlocks"] },
) {
  if (rotation || slots.length < 2) return;
  const last = slots.length - 1;
  if (canSafelyReorder(slots.map(s => s.resolved), character)) return { pinEndIndex: applyLast ? last : undefined };
  const armor = slots[0].gearIds;
  if (armor.size !== ARMOR_SLOTS.length) return;
  const shared = slots.every(({ gearIds, resolved, targets, pins }) => {
    if (resolved.weapons.length || resolved.subclass || resolved.artifact ||
        gearIds.size !== armor.size || [...gearIds].some(id => !armor.has(id))) return false;
    return targets.items.every(target => {
      // Without unlocks, a shader installed earlier in the run can become protected.
      if (target.kind === "cosmetic") return !!fashionUnlocks &&
        target.sockets.every(s => s.protect === undefined && s.current !== undefined);
      if (target.kind !== "armor") return false;
      const fixed = pins?.[target.itemInstanceId];
      return target.sockets.every(s => s.current !== undefined && (s.plug === undefined || fixed?.[s.index] === s.plug));
    });
  });
  // Preserve the final state of shared armor even when restoring a matched slot.
  if (shared) return { pinEndIndex: last };
}

/**
 * Order `entries` by greedily picking the cheapest next slot on replayed socket state.
 * When `pinEndIndex` is set (0-based index into `entries`), that entry runs last so the
 * character naturally ends up wearing it. Try a single pair exchange on the cheaper
 * of greedy and plain order, keeping the existing order on ties.
 */
export function orderSlots<T>(
  entries: readonly OrderableSlot<T>[],
  initial: SlotReplayState,
  pinEndIndex?: number,
): T[] {
  const n = entries.length;
  if (n <= 1) return entries.map((e) => e.item);

  if (!sameManagedSockets(entries)) return entries.map(e => e.item);

  const validPin = pinEndIndex !== undefined && pinEndIndex >= 0 && pinEndIndex < n ? pinEndIndex : undefined;
  const naturalOrder = Array.from({ length: n }, (_, i) => i);
  if (validPin !== undefined && validPin !== n - 1) {
    naturalOrder.splice(validPin, 1);
    naturalOrder.push(validPin);
  }
  // Restrict every replay to targeted items. A matching inactive mod can
  // stay installed but fail if either search removes and reinstalls it.
  const live = new Map<string, LiveItem>();
  for (const { targets } of entries) for (const { itemInstanceId: id } of targets.items) {
    const item = initial.live.get(id);
    if (!item || item.sockets.some(socketInactive)) return naturalOrder.map(i => entries[i].item);
    live.set(id, item);
  }
  const start = { gearIds: initial.gearIds, live };
  const natural = replayTotalCost(entries, naturalOrder, start);
  if (!natural) return naturalOrder.map(i => entries[i].item);

  const state = cloneState(start);
  const used = new Array<boolean>(n).fill(false);
  if (validPin !== undefined) used[validPin] = true;
  const greedyOrder: number[] = [];
  const steps = validPin !== undefined ? n - 1 : n;

  for (let step = 0; step < steps; step++) {
    let best = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const c = applyStepCost(state, entries[i], false).cost;
      if (c < bestCost) {
        bestCost = c;
        best = i;
      }
    }
    if (best < 0) break;
    used[best] = true;
    greedyOrder.push(best);
    applyStepCost(state, entries[best], true);
  }
  if (validPin !== undefined) greedyOrder.push(validPin);
  const greedy = replayTotalCost(entries, greedyOrder, start);
  const chosen = greedy && greedy.cost < natural.cost
    ? improveOrder(entries, greedyOrder, start, greedy)
    : improveOrder(entries, naturalOrder, start, natural);
  return chosen.map((i) => entries[i].item);
}
