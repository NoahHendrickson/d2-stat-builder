// Order the slots an activity set has to apply by replaying real socket state with
// `planFromLive`: loadouts sharing armor, subclass, or artifact setups run back-to-back,
// minimizing slow InsertSocketPlugFree calls. Keeps plain slot order whenever greedy isn't
// strictly cheaper, and only reorders when every slot specifies weapons, subclass, and
// artifact so reordering never changes what an unset slot inherits.
// Pure — runtime imports stay relative so the module runs under vitest.
import type { Armory, ArmoryCharacter } from "../armory/fetch";
import { NO_PROTECTED_PLUGS, planFromLive, type ApplyTargets, type LiveItem, type LiveSocket } from "./apply-targets";
import type { ResolvedLoadout } from "./resolve";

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
    live.set(p.instanceId, {
      sockets: sparseSockets(entries),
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
): number {
  const plan = planFromLive(entry.targets, (id) => state.live.get(id), NO_PROTECTED_PLUGS);
  let swaps = 0;
  for (const id of entry.gearIds) {
    if (!state.gearIds.has(id)) swaps++;
  }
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
  return plan.plugs.length * PLUG_WEIGHT + swaps * GEAR_WEIGHT;
}

function replayTotalCost<T>(
  entries: readonly OrderableSlot<T>[],
  order: readonly number[],
  initial: SlotReplayState,
): number {
  const state = cloneState(initial);
  let total = 0;
  for (const idx of order) total += applyStepCost(state, entries[idx], true);
  return total;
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
 * Reordering is only safe when every loadout being applied specifies all 3 weapon slots,
 * a subclass owned by `character`, and an artifact owned by `character` — otherwise
 * snapshots capture whatever unset gear the previous slot left equipped.
 */
export function canSafelyReorder(
  resolved: readonly ResolvedLoadout[],
  character: ArmoryCharacter,
): boolean {
  if (resolved.length <= 1) return false;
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

/**
 * Order `entries` by greedily picking the cheapest next slot on replayed socket state.
 * When `pinEndIndex` is set (0-based index into `entries`), that entry runs last so the
 * character naturally ends up wearing it. Keeps plain input order unless greedy is
 * strictly cheaper (and preserves input order on ties).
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
  const naturalCost = replayTotalCost(entries, naturalOrder, initial);

  const state = cloneState(initial);
  const used = new Array<boolean>(n).fill(false);
  if (validPin !== undefined) used[validPin] = true;
  const greedyOrder: number[] = [];
  let greedyCost = 0;
  const steps = validPin !== undefined ? n - 1 : n;

  for (let step = 0; step < steps; step++) {
    let best = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const c = applyStepCost(state, entries[i], false);
      if (c < bestCost) {
        bestCost = c;
        best = i;
      }
    }
    if (best < 0) break;
    used[best] = true;
    greedyOrder.push(best);
    greedyCost += applyStepCost(state, entries[best], true);
  }
  if (validPin !== undefined) {
    greedyOrder.push(validPin);
    greedyCost += applyStepCost(state, entries[validPin], true);
  }

  const chosen = greedyCost < naturalCost ? greedyOrder : naturalOrder;
  return chosen.map((i) => entries[i].item);
}
