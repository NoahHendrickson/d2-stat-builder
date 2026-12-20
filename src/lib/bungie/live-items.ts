// Each target item's sockets and energy as the apply's inserts change them, and how sure
// that is. Bungie's answer to an insert is newer than a GetItem read, which can lag it by
// seconds, so the two are told apart: only the first makes a state `confirmed`.
import { energyWithSockets } from "../loadouts/energy";
import { socketInactive, type ApplyTargets, type LiveItem, type LiveSocket, type PlannedPlug } from "../loadouts/apply-targets";
import type { PlugRequest } from "./equip-server";

/**
 * How a plug's placement was told: from the insert's own answer, a re-read of the item,
 * Bungie's "already has that plug" (1679), or not at all (neither said).
 */
export type CheckedBy = "response" | "reread" | "already" | "unchecked";

/** Whether `item`'s live sockets show `plug.plugItemHash` in `plug.socketIndex`. */
export function holds(item: LiveItem, plug: Pick<PlugRequest, "socketIndex" | "plugItemHash">): boolean {
  return (item.sockets[plug.socketIndex]?.plugHash ?? 0) === plug.plugItemHash;
}

/**
 * The live reads with `known` laid over them: an item the client has a confirmed state for
 * is planned from that (its sockets and energy; the read's energy adjusted for socket changes when absent, and
 * the read's `worn`), since GetItem can lag the run's own inserts by seconds.
 */
export function withKnown(
  live: ReadonlyMap<string, LiveItem>,
  known: Readonly<Record<string, LiveItem>> | undefined,
  energyFromRead: (read: LiveItem, sockets: LiveSocket[], id: string) => LiveItem["energy"] = read => read.energy,
): Map<string, LiveItem> {
  const out = new Map(live);
  for (const [id, item] of Object.entries(known ?? {})) {
    const read = live.get(id);
    const energy = item.energy ?? (read && energyFromRead(read, item.sockets, id));
    out.set(id, {
      sockets: item.sockets,
      ...(energy ? { energy } : {}),
      ...(read?.worn !== undefined ? { worn: read.worn } : {}),
    });
  }
  return out;
}

/** `sockets` with `plug` in its socket. */
function patched(sockets: readonly LiveSocket[], plug: PlugRequest): LiveSocket[] {
  const out = [...sockets];
  out[plug.socketIndex] = { ...out[plug.socketIndex], plugHash: plug.plugItemHash };
  return out;
}

/**
 * Trim Bungie's raw socket state to the `LiveItem` fields streamed back to the client,
 * marked `confirmed` when it is sure.
 */
function compactLiveItem(item: LiveItem, confirmed: boolean): LiveItem {
  return {
    sockets: item.sockets.map((s) => ({
      ...(s.plugHash !== undefined ? { plugHash: s.plugHash } : {}),
      ...(s.isVisible !== undefined ? { isVisible: s.isVisible } : {}),
      ...(s.isEnabled !== undefined ? { isEnabled: s.isEnabled } : {}),
    })),
    ...(item.energy ? { energy: item.energy } : {}),
    ...(confirmed ? { confirmed: true as const } : {}),
  };
}

interface Entry {
  item: LiveItem;
  /** From Bungie's own insert answers, not a read. */
  socketsConfirmed: boolean;
  energyConfirmed: boolean;
}

export function trackLiveItems({ targets, live, known, preferReceipts, read, onEnergyReread }: {
  targets: ApplyTargets;
  /** The reads made before any insert. */
  live: ReadonlyMap<string, LiveItem>;
  /** States an activity-set run confirmed in its earlier slots. */
  known: Readonly<Record<string, LiveItem>> | undefined;
  preferReceipts: boolean;
  read: (itemInstanceId: string) => Promise<LiveItem | undefined>;
  onEnergyReread?: () => void;
}) {
  const armor = new Map(targets.items.filter(t => t.kind === "armor").map(t => [t.itemInstanceId, t.sockets]));
  const energyFromRead = (from: LiveItem, sockets: LiveSocket[], id: string) => {
    const before = armor.get(id)?.map(({ index }) => ({ index, plugHash: from.sockets[index]?.plugHash }));
    return energyWithSockets(from.energy, before ?? [], sockets, h => targets.costs[h] ?? 0);
  };
  const entries = new Map<string, Entry>([...withKnown(live, known, energyFromRead)].map(([id, item]) =>
    [id, { item, socketsConfirmed: !!known?.[id], energyConfirmed: !!known?.[id]?.energy }]));
  /** Mod, perk and subclass inserts that went in, per item: whether a refused one has a reason to go again. */
  const writes = new Map<string, number>();
  /** `item:socket` of every armor insert that went in. */
  const armorWrites = new Set<string>();

  /** Is `hash`'s armor energy cost known: priced, or the socket's empty plug? */
  const costKnown = (plug: PlugRequest, hash: number) => hash === 0 || hash in targets.costs ||
    armor.get(plug.itemInstanceId)?.find(s => s.index === plug.socketIndex)?.empty === hash;

  /**
   * Record the item's state once `plug` is in: its sockets, its energy, and whether both
   * are sure. They are only when they come from the insert's own answer, or are worked out
   * exactly from a sure state. When an armor answer leaves energy out and it can't be
   * worked out surely, the energy is re-read.
   */
  async function record(plug: PlannedPlug, checked: { by: CheckedBy; item?: LiveItem }) {
    const id = plug.itemInstanceId;
    const prev = entries.get(id);
    // A clear response can show the requested final plug instead. Keep the
    // receipt without counting a write or inferring a confirmed energy delta.
    if (checked.item && !holds(checked.item, plug)) {
      const energy = checked.item.energy ?? (prev && energyFromRead(prev.item, checked.item.sockets, id));
      entries.set(id, { item: { ...checked.item, energy }, socketsConfirmed: true, energyConfirmed: !!checked.item.energy });
      return;
    }
    if (plug.kind !== "cosmetic") writes.set(id, (writes.get(id) ?? 0) + 1);
    if (plug.kind === "armor") armorWrites.add(`${id}:${plug.socketIndex}`);
    const updated = checked.item;
    const prevHash = prev?.item.sockets[plug.socketIndex]?.plugHash ?? 0;
    // Bungie said "already there" (1679), and the last state agreed.
    if (!updated && (!prev || prevHash === plug.plugItemHash)) return;
    const base = updated ?? prev!.item;
    const sockets = updated?.sockets ?? patched(prev!.item.sockets, plug);
    const prevEnergy = prev?.item.energy;
    const carried = updated?.energy === undefined && prevEnergy !== undefined;
    const armorCarried = carried && plug.kind === "armor";
    let energy = updated?.energy ?? prevEnergy;
    if (armorCarried && prev) energy = energyFromRead(prev.item, sockets, id);
    const confirmed =
      checked.by === "response" &&
      (updated?.energy !== undefined ||
        (carried
          ? !!prev?.energyConfirmed && (!armorCarried || (costKnown(plug, prevHash) && costKnown(plug, plug.plugItemHash)))
          : plug.kind !== "armor"));
    if (armorCarried && !confirmed) {
      onEnergyReread?.();
      const fresh = await read(id);
      if (fresh?.energy) energy = energyFromRead(fresh, sockets, id);
    }
    const keepResponseSockets = plug.kind === "cosmetic" || (preferReceipts && (plug.kind === "armor" || !!prev?.socketsConfirmed));
    const socketsConfirmed = confirmed || (keepResponseSockets && checked.by === "response");
    entries.set(id, { item: { ...base, sockets, ...(energy ? { energy } : {}) }, socketsConfirmed, energyConfirmed: confirmed && !!energy });
  }

  return {
    armorWrites: armorWrites as ReadonlySet<string>,
    get: (id: string) => entries.get(id)?.item,
    writes: (id: string) => writes.get(id) ?? 0,
    record,
    /** Bungie accepted an insert on `id` that can't be shown in: its state is no longer sure. */
    doubt(id: string) {
      const entry = entries.get(id);
      if (entry) entries.set(id, { ...entry, socketsConfirmed: false, energyConfirmed: false });
    },
    /** Read `id` again for the `sockets` it shows closed, and take only the ones that have opened. */
    async reopen(id: string, sockets: (index: number) => boolean) {
      const fresh = (await read(id))?.sockets;
      const entry = entries.get(id);
      const opened = (s: LiveSocket, i: number) => sockets(i) && socketInactive(s) && !!fresh?.[i] && !socketInactive(fresh[i]);
      if (!entry?.item.sockets.some(opened)) return;
      // What a read shows is never confirmed.
      entries.set(id, { ...entry, socketsConfirmed: false,
        item: { ...entry.item, sockets: entry.item.sockets.map((s, i) => (opened(s, i) ? fresh![i] : s)) } });
    },
    /** Every item's state as sent to the client. */
    states: () => Object.fromEntries([...entries].map(([id, { item, socketsConfirmed, energyConfirmed }]) => {
      const socketsOnly = socketsConfirmed && !energyConfirmed;
      return [id, compactLiveItem(socketsOnly ? { sockets: item.sockets } : item, socketsConfirmed)];
    })),
  };
}
