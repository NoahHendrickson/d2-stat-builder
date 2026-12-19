// The socket half of /api/bungie/apply-loadout: read each target item's live sockets,
// plan the inserts from them (apply-targets.ts), then run them one at a time, checking
// each stayed in before the next. A plug Bungie accepted that isn't in its socket (or
// can't be checked) gets one more try.
import { energyWithSockets } from "../loadouts/energy";
import { SINGLE_APPLY, type ApplyPolicy } from "../loadouts/apply-policy";
import type { HttpClient } from "bungie-api-ts/http";
import {
  getItem,
  type BungieMembershipType,
  type DestinyComponentType,
  type DestinyItemResponse,
} from "bungie-api-ts/destiny2";
import { BungieHttpError } from "./http";
import { protectedPlugHashes } from "./protected-plugs";
import { withThrottleRetry } from "./throttle";
import {
  plugInserter,
  type PlugAttempt,
  type PlugInserterOptions,
  type PlugProgressEvent,
  type PlugRequest,
  type ItemResult,
  type PlugResult,
} from "./equip-server";
import {
  HIDDEN_ARMOR,
  socketInactive,
  NO_PROTECTED_PLUGS,
  planFromLive,
  verificationProblem,
  type ApplyTargets,
  type ItemTarget,
  type LiveItem,
  type LivePlan,
  type LiveSocket,
  type PlannedPlug,
} from "../loadouts/apply-targets";

/** ItemInstances (energy) + ItemSockets (what's plugged). */
const LIVE_COMPONENTS = [300, 305] as DestinyComponentType[];

export const NOT_STUCK_MESSAGE =
  "Bungie accepted it, but it didn't stay in the socket — apply again";
export const UNCHECKED_MESSAGE =
  "Bungie accepted it, but couldn't show whether it went in — refresh your gear to check";
export const DISPLACED_MESSAGE = "Bungie shows something else in that slot — apply again";
export const CLOSED_SOCKET_MESSAGE = "Bungie shows that subclass slot as closed — apply again";
export const NOT_WORN_MESSAGE =
  "Skipped — that piece isn't equipped any more. Refresh your gear, then apply again";

/**
 * Each item's live sockets and energy, and whether `characterId` wears it: one GetItem per
 * item, all at once. Reads aren't item actions, so Bungie's spacing rules don't apply. An
 * item that can't be read is left out (the caller falls back to the client's copy); a 401
 * is re-thrown.
 */
export async function readLiveItems({
  http,
  membershipType,
  membershipId,
  characterId,
  itemInstanceIds,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  membershipId: string;
  characterId: string;
  itemInstanceIds: readonly string[];
}): Promise<Map<string, LiveItem>> {
  const out = new Map<string, LiveItem>();
  await Promise.all(
    [...new Set(itemInstanceIds)].map(async (itemInstanceId) => {
      try {
        const res = await withThrottleRetry(() =>
          getItem(http, {
            membershipType,
            destinyMembershipId: membershipId,
            itemInstanceId,
            components: LIVE_COMPONENTS,
          }),
        );
        const item = liveItemFrom(res?.Response);
        const worn = isWornBy(res?.Response, characterId);
        if (item) out.set(itemInstanceId, worn === undefined ? item : { ...item, worn });
      } catch (err) {
        if (err instanceof BungieHttpError && err.status === 401) throw err;
      }
    }),
  );
  return out;
}

/** A DestinyItemResponse (GetItem, or an insert's `item`) → its sockets + energy; undefined without sockets. */
function liveItemFrom(response: DestinyItemResponse | undefined): LiveItem | undefined {
  const sockets = response?.sockets?.data?.sockets;
  if (!Array.isArray(sockets)) return undefined;
  const energy = response?.instance?.data?.energy;
  return {
    sockets,
    ...(energy ? { energy: { capacity: energy.energyCapacity, used: energy.energyUsed } } : {}),
  };
}

/** Is the item equipped on `characterId`? Undefined when the response has no instance data. */
function isWornBy(response: DestinyItemResponse | undefined, characterId: string): boolean | undefined {
  const instance = response?.instance?.data;
  if (!instance) return undefined;
  return instance.isEquipped && response?.characterId === characterId;
}

/** Whether `item`'s live sockets show `plug.plugItemHash` in `plug.socketIndex`. */
function holds(item: LiveItem, plug: Pick<PlugRequest, "socketIndex" | "plugItemHash">): boolean {
  return (item.sockets[plug.socketIndex]?.plugHash ?? 0) === plug.plugItemHash;
}

/**
 * Trim Bungie's raw socket state to the `LiveItem` fields streamed back to the client,
 * marked `confirmed` when it is sure (see `applyPlugTargets`).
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

/**
 * How a plug's placement was told: from the insert's own answer, a re-read of the item,
 * Bungie's "already has that plug" (1679), or not at all (neither said).
 */
export type CheckedBy = "response" | "reread" | "already" | "unchecked";

/** One planned insert, settled. */
export interface PlugOutcome {
  result: PlugResult;
  retried: boolean;
  /** Absent when the insert failed before anything could be checked, or was skipped. */
  checkedBy?: CheckedBy;
  /** Not attempted: the item's equip failed, or (fashion) the character no longer wears it. */
  skipped?: true;
  /** Refused for energy (1676) at first and tried again after the piece's later inserts. */
  deferred?: true;
  /** Freeing this mod's old socket, or putting it back, failed: don't try the piece's energy again. */
  recoveryFailed?: true;
}

/** Counts for the one log line an apply writes. Hashes and counts only. */
export interface PlugSummary {
  items: number;
  /** Items Bungie didn't return, planned from the client's copy. */
  readFailed: number;
  /** Inserts planned from live state, and targets already in place. */
  sent: number;
  inPlace: number;
  /** Inserts that are in place at the end. */
  inserted: number;
  retried: number;
  /** Armor inserts refused for energy (1676) and tried again later, however that went. */
  deferred: number;
  failed: number;
  /** Not attempted: the item's equip failed, or (fashion) the character no longer wears it. */
  skipped: number;
  /** Fashion left as it is: the socket's plug couldn't be put back. */
  kept: number;
  /** One count per settled plug: how its placement was told. */
  checked: Record<CheckedBy, number>;
  overEnergy: number;
  /** PlatformErrorCode → how many inserts ended with it. */
  codes: Record<number, number>;
  failedHashes: number[];
}

/** The log line's counts, from the plan and whatever outcomes there are (a cancelled apply has some). */
export function summarize(items: number, plan: LivePlan, outcomes: readonly PlugOutcome[]): PlugSummary {
  const summary: PlugSummary = {
    items,
    readFailed: plan.fromSnapshot.length,
    sent: plan.plugs.length,
    inPlace: plan.inPlace.length,
    inserted: 0,
    retried: 0,
    deferred: 0,
    failed: 0,
    skipped: 0,
    kept: plan.kept.length,
    checked: { response: 0, reread: 0, already: 0, unchecked: 0 },
    overEnergy: plan.overEnergy.length,
    codes: {},
    failedHashes: [],
  };
  for (const o of outcomes) {
    if (o.retried) summary.retried++;
    if (o.deferred) summary.deferred++;
    if (o.checkedBy) summary.checked[o.checkedBy]++;
    const { code } = o.result;
    if (code !== undefined) summary.codes[code] = (summary.codes[code] ?? 0) + 1;
    if (o.result.ok) summary.inserted++;
    else if (o.skipped) summary.skipped++;
    else {
      summary.failed++;
      summary.failedHashes.push(o.result.plugItemHash);
    }
  }
  return summary;
}

const SKIPPED_ITEM: Record<ItemTarget["kind"], string> = {
  armor: "its armor piece",
  subclass: "the subclass",
  artifact: "the artifact",
  cosmetic: "its armor piece",
};

/** Pre-fetched live item sockets and protected plug hashes for `applyPlugTargets`. */
export interface LiveApplyData {
  live: Map<string, LiveItem>;
  protectedPlugs: ReadonlySet<number>;
  /**
   * Item states an activity-set run confirmed in its earlier slots, from Bungie's answers
   * to their inserts. Newer than a GetItem read, which can lag those inserts.
   */
  known?: Readonly<Record<string, LiveItem>>;
}

/**
 * Start reading every target item's live sockets and (when fashion is present) Bungie's
 * protected plugs concurrently, keeping the two promises separate so `alreadyWorn` never
 * waits on protected plugs. Safe to start before `stageAndEquip` (transfers and equips
 * never change sockets or energy); makes no calls when `targets.items` is empty.
 */
export function startApplyLiveData({
  http,
  membershipType,
  membershipId,
  characterId,
  targets,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  membershipId: string;
  characterId: string;
  targets: ApplyTargets;
}): {
  livePromise: Promise<Map<string, LiveItem>>;
  protectedPromise: Promise<ReadonlySet<number>>;
} {
  const livePromise = readLiveItems({
    http,
    membershipType,
    membershipId,
    characterId,
    itemInstanceIds: targets.items.map((t) => t.itemInstanceId),
  });
  const protectedPromise: Promise<ReadonlySet<number>> = targets.items.some((t) => t.kind === "cosmetic")
    ? protectedPlugHashes(http)
    : Promise.resolve(NO_PROTECTED_PLUGS);
  // Avoid unhandled rejections if stageAndEquip throws (e.g. cancelled) before awaiting.
  livePromise.catch(() => {});
  protectedPromise.catch(() => {});
  return { livePromise, protectedPromise };
}

/** Re-read any target ids missing from `live` (e.g., if a concurrent GetItem failed mid-transfer). */
export async function rereadMissingLiveItems({
  http,
  membershipType,
  membershipId,
  characterId,
  targets,
  live,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  membershipId: string;
  characterId: string;
  targets: ApplyTargets;
  live: Map<string, LiveItem>;
}): Promise<Map<string, LiveItem>> {
  const missing = [...new Set(targets.items.map((t) => t.itemInstanceId))].filter((id) => !live.has(id));
  if (missing.length === 0) return live;
  const recovered = await readLiveItems({
    http,
    membershipType,
    membershipId,
    characterId,
    itemInstanceIds: missing,
  });
  for (const [id, item] of recovered) live.set(id, item);
  return live;
}

/**
 * Read every target item's live sockets (and Bungie's protected plugs when fashion is
 * present), in parallel.
 */
export async function readApplyLiveData(params: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  membershipId: string;
  characterId: string;
  targets: ApplyTargets;
}): Promise<LiveApplyData> {
  const { livePromise, protectedPromise } = startApplyLiveData(params);
  const [live, protectedPlugs] = await Promise.all([livePromise, protectedPromise]);
  return { live, protectedPlugs };
}

/** DestinyFailedPlugInsertionRules: the mod can't go in, usually for want of armor energy. */
const PLUG_RULES_FAILED = 1676;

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
 * Plan and run the socket targets after equipping, given what the equips did (`equip`).
 * Items with a state in `liveData.known` (confirmed by an activity-set run's earlier
 * slots) are planned from it rather than their read. Inserts on an item whose equip failed
 * are reported as skipped, not attempted; so is fashion on a piece the character no longer
 * wears (a piece equipped by this request counts as worn, in case the read lags the equip).
 * Every item is read, so plugs already in place are reported in place even on a skipped
 * one. An armor insert refused for energy (1676) goes once more after the piece's later
 * armor inserts, if any of them went in: a plan made from a lagging read can free the
 * energy too late. Its step stays active on the apply card until then.
 *
 * Aspects decide which fragment sockets are open, so when aspects change, the fragments are
 * planned again from the last aspect's answer. At the end the live sockets are compared with
 * the targets once more: one pass repairs what differs, and what still isn't there becomes a
 * failed outcome (a set reports it as its `verificationError` instead). Outcomes come back
 * one per planned insert, and through `onOutcome` as each settles.
 */
export async function applyPlugTargets({
  targets,
  policy = SINGLE_APPLY,
  membershipId,
  equip,
  liveData,
  onPlanned,
  onReplanned,
  onEnergyReread,
  onOutcome,
  onProgress,
  ...inserter
}: PlugInserterOptions & {
  policy?: ApplyPolicy;
  targets: ApplyTargets;
  membershipId: string;
  /** One result per item this request staged and equipped. */
  equip: readonly ItemResult[];
  /** Pre-fetched live item reads (e.g. overlapped with `stageAndEquip`). */
  liveData?: LiveApplyData;
  onPlanned?: (plan: Omit<LivePlan, "plugs"> & { plugs: Omit<PlannedPlug, "refill">[] }) => void;
  /** The plan changed while running: what left it, what it gained (to insert, or `inPlace`), and all its `plugs` now. */
  onReplanned?: (change: { dropped: PlugRequest[]; added: PlannedPlug[]; inPlace: PlugRequest[]; plugs: PlannedPlug[] }) => void;
  onEnergyReread?: () => void;
  onOutcome?: (outcome: PlugOutcome) => void;
  onProgress?: (event: PlugProgressEvent) => void;
}): Promise<{ verificationError?: string; plan: LivePlan; outcomes: PlugOutcome[]; items: Record<string, LiveItem> }> {
  const { http, membershipType, characterId } = inserter;
  const read = (ids: string[]) =>
    readLiveItems({ http, membershipType, membershipId, characterId, itemInstanceIds: ids });
  const data = liveData ?? (await readApplyLiveData({ http, membershipType, membershipId, characterId, targets }));
  const armor = new Map(targets.items.filter(t => t.kind === "armor").map(t => [t.itemInstanceId, t.sockets]));
  const energyFromRead = (read: LiveItem, sockets: LiveSocket[], id: string) => {
    const before = armor.get(id)?.map(({ index }) => ({ index, plugHash: read.sockets[index]?.plugHash }));
    return energyWithSockets(read.energy, before ?? [], sockets, h => targets.costs[h] ?? 0);
  };
  const live = withKnown(data.live, data.known, energyFromRead);
  /** Each item's latest state, and whether it is sure: from Bungie's own insert answers. */
  const finalLive = new Map([...live].map(([id, item]) => {
    const known = data.known?.[id];
    return [id, { item, socketsConfirmed: !!known, energyConfirmed: !!known?.energy }] as const;
  }));
  const equipFailed = new Map(equip.flatMap((r) => (r.ok ? [] : [[r.itemInstanceId, r.message ?? "Equip failed"] as const])));
  const equipped = new Set(equip.flatMap((r) => (r.ok ? [r.itemInstanceId] : [])));
  const liveItem = (id: string) => {
    const item = finalLive.get(id)?.item;
    return item && equipped.has(id) ? { ...item, worn: true } : item;
  };
  const diff = (scope = targets) => planFromLive(scope, liveItem, data.protectedPlugs, policy);
  const plan = diff();
  const subclass = targets.items.find(t => t.kind === "subclass");
  const inGroup = (p: PlugRequest, kind: "aspect" | "fragment") =>
    p.itemInstanceId === subclass?.itemInstanceId && subclass.groups.some(g => g.kind === kind &&
      p.socketIndex >= g.start && p.socketIndex < g.start + g.count);
  // Keep the temporary clear marker out of the progress stream.
  const asStep = (p: PlannedPlug): PlannedPlug => {
    const { refill, ...step } = p;
    return refill === undefined ? p : step;
  };
  onPlanned?.({ ...plan, plugs: plan.plugs.map(asStep) });

  /** Why a planned insert isn't attempted, if it isn't. */
  const skipMessage = (plug: PlannedPlug): string | undefined => {
    const failure = equipFailed.get(plug.itemInstanceId);
    if (failure !== undefined) return `Skipped — ${SKIPPED_ITEM[plug.kind]} wasn't equipped (${failure})`;
    return plug.notWorn ? NOT_WORN_MESSAGE : undefined;
  };

  // Aspect changes can open and close fragment sockets, so fragments wait for the last one.
  const lastAspect = plan.plugs.findLast(p => inGroup(p, "aspect"));
  const waiting = lastAspect && skipMessage(lastAspect) === undefined
    ? plan.plugs.filter(p => inGroup(p, "fragment")) : undefined;
  if (waiting) plan.plugs = plan.plugs.filter(p => !waiting.includes(p));

  /**
   * The fragments' plan now the aspects are in. These aspects open every socket of the
   * group, so one still closed means the last answer predates them: read it once more, and
   * take only what that opened.
   */
  const fragmentsNow = async ({ itemInstanceId: id }: PlugRequest, aspectsIn: boolean) => {
    const entry = finalLive.get(id);
    const closed = (s: LiveSocket, i: number) =>
      socketInactive(s) && inGroup({ itemInstanceId: id, socketIndex: i, plugItemHash: 0 }, "fragment");
    if (aspectsIn && entry?.item.sockets.some(closed)) {
      const fresh = (await read([id])).get(id)?.sockets;
      const sockets = entry.item.sockets.map((s, i) => (closed(s, i) && fresh?.[i] && !closed(fresh[i], i) ? fresh[i] : s));
      finalLive.set(id, { ...entry, item: { ...entry.item, sockets } });
    }
    const now = diff();
    const fragment = (p: PlugRequest) => inGroup(p, "fragment");
    return { added: now.plugs.filter(fragment), inPlace: now.inPlace.filter(fragment) };
  };

  const insert = plugInserter(inserter);
  /** Armor inserts that went in, per piece: whether a deferred one has a reason to go again. */
  const landed = new Map<string, number>();
  const armorWrites = new Set<string>();
  /** The socket's empty plug, for the armor sockets the targets manage. */
  const emptyPlug = new Map(
    targets.items.flatMap((t) =>
      t.kind === "armor" ? t.sockets.map((s) => [`${t.itemInstanceId}:${s.index}`, s.empty] as const) : [],
    ),
  );
  /** Is `hash`'s armor energy cost known: priced, or the socket's empty plug? */
  const costKnown = (plug: PlugRequest, hash: number) =>
    hash === 0 || hash in targets.costs || emptyPlug.get(`${plug.itemInstanceId}:${plug.socketIndex}`) === hash;
  /**
   * Record the item's state once `plug` is in: its sockets, its energy, and whether both
   * are sure. They are only when they come from the insert's own answer, or are worked out
   * exactly from a sure state. When an armor answer leaves energy out and it can't be
   * worked out surely, the energy is re-read.
   */
  const recordLive = async (plug: PlannedPlug, checked: { by: CheckedBy; item?: LiveItem }) => {
    const id = plug.itemInstanceId;
    // A clear response can show the requested final plug instead. Keep the
    // receipt without counting a write or inferring a confirmed energy delta.
    if (checked.item && !holds(checked.item, plug)) {
      const prior = finalLive.get(id)?.item;
      const energy = checked.item.energy ?? (prior && energyFromRead(prior, checked.item.sockets, id));
      finalLive.set(id, { item: { ...checked.item, energy }, socketsConfirmed: true, energyConfirmed: !!checked.item.energy });
      return;
    }
    if (plug.kind === "armor") {
      landed.set(id, (landed.get(id) ?? 0) + 1);
      armorWrites.add(`${id}:${plug.socketIndex}`);
    }
    const prev = finalLive.get(id);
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
      const fresh = (await read([id])).get(id);
      if (fresh?.energy) energy = energyFromRead(fresh, sockets, id);
    }
    const keepResponseSockets = plug.kind === "cosmetic" || (policy.preferReceipts && (plug.kind === "armor" || !!prev?.socketsConfirmed));
    const socketsConfirmed = confirmed || (keepResponseSockets && checked.by === "response");
    finalLive.set(id, { item: { ...base, sockets, ...(energy ? { energy } : {}) }, socketsConfirmed, energyConfirmed: confirmed && !!energy });
  };
  // Only live state and direct receipts can supersede a clear. A reread may lag.
  const satisfied = (step: PlannedPlug, hash?: number) =>
    hash === step.plugItemHash || (step.refill !== undefined && hash === step.refill);
  /** Is the plug in after an insert Bungie accepted? `inPlace` undefined: it can't be told. */
  const check = async (
    plug: PlannedPlug,
    attempt: Extract<PlugAttempt, { ok: true }>,
  ): Promise<{ inPlace?: boolean; by: CheckedBy; item?: LiveItem }> => {
    if (attempt.alreadyThere) return { inPlace: true, by: "already" };
    const fromRes = liveItemFrom(attempt.response?.item);
    if (fromRes) return { inPlace: satisfied(plug, fromRes.sockets[plug.socketIndex]?.plugHash ?? 0), by: "response", item: fromRes };
    const item = (await read([plug.itemInstanceId])).get(plug.itemInstanceId);
    if (!item) return { by: "unchecked" };
    return { inPlace: holds(item, plug), by: "reread", item };
  };
  const failed = (plug: PlugRequest, message: string): PlugResult => ({ ...plug, ok: false, message });
  /** Bungie accepted an insert on `id` that can't be shown in: its state is no longer sure. */
  const doubt = (id: string) => {
    const entry = finalLive.get(id);
    if (entry) finalLive.set(id, { ...entry, socketsConfirmed: false, energyConfirmed: false });
  };

  function cosmeticStillSafe({ itemInstanceId, socketIndex }: PlugRequest, current?: number) {
    if (current !== undefined && data.protectedPlugs.has(current)) return false;
    if (!policy.guardCosmetics) return true;
    const target = targets.items.find(t => t.kind === "cosmetic" && t.itemInstanceId === itemInstanceId);
    const socket = target?.kind === "cosmetic" && target.sockets.find(s => s.index === socketIndex);
    return current !== undefined && socket && current === (socket.current ?? 0);
  }

  /** Insert, check, and (once) retry one plug: done before the next, which may depend on it. */
  const attemptWrite = async (planned: PlannedPlug): Promise<PlugOutcome> => {
    const { itemInstanceId, socketIndex, plugItemHash } = planned;
    const plug: PlugRequest = { itemInstanceId, socketIndex, plugItemHash };
    const start = () => onProgress?.({ phase: "start", plug });
    if (planned.kind === "armor" && (policy.verify || planned.refill !== undefined)) {
      const socket = liveItem(itemInstanceId)?.sockets[socketIndex];
      if (satisfied(planned, socket?.plugHash)) return { result: { ...plug, ok: true }, retried: false };
      if (policy.verify && socket?.isVisible === false) return { result: failed(plug, HIDDEN_ARMOR), retried: false };
    }
    if (planned.kind === "cosmetic") {
      const current = liveItem(itemInstanceId)?.sockets[socketIndex]?.plugHash;
      if (current === plugItemHash) return { result: { ...plug, ok: true }, retried: false };
      if (!cosmeticStillSafe(plug, current)) {
        return { result: failed(plug, "Cosmetic changed or unavailable. Refresh to protect it."), retried: false };
      }
    }
    const first = await insert(plug, start);
    if (!first.ok && first.unknown) doubt(itemInstanceId);
    if (!first.ok) return { result: { ...plug, ...first }, retried: false };
    const before = await check(planned, first);
    if (before.inPlace) {
      await recordLive(planned, before);
      return { result: { ...plug, ok: true }, retried: false, checkedBy: before.by };
    }

    const hiddenArmor = policy.verify && planned.kind === "armor" && before.item?.sockets[socketIndex]?.isVisible === false;
    if (hiddenArmor || (policy.guardCosmetics && planned.kind === "cosmetic") || (policy.abortOnAmbiguous && before.inPlace === undefined)) {
      doubt(itemInstanceId);
      return { result: failed(plug, hiddenArmor ? HIDDEN_ARMOR : UNCHECKED_MESSAGE), retried: false, checkedBy: before.by };
    }
    const second = await insert(plug, start);
    if (!second.ok) {
      doubt(itemInstanceId);
      // A retry that couldn't go out (out of time, throttled) says nothing about the first try.
      const message = before.inPlace === undefined ? UNCHECKED_MESSAGE : second.message;
      return { result: { ...plug, ...second, message }, retried: true, checkedBy: before.by };
    }
    const after = await check(planned, second);
    if (after.inPlace) {
      await recordLive(planned, after);
      return { result: { ...plug, ok: true }, retried: true, checkedBy: after.by };
    }
    doubt(itemInstanceId);
    const message = after.inPlace === false ? NOT_STUCK_MESSAGE : UNCHECKED_MESSAGE;
    return { result: failed(plug, message), retried: true, checkedBy: after.by };
  };

  // Unassigned free plugs normally stay. Only release one after a rules
  // refusal at its new socket, and never take a requested or inactive copy.
  async function attemptPlug(step: PlannedPlug): Promise<PlugOutcome> {
    const refusal = await attemptWrite(step);
    const { itemInstanceId: id, socketIndex, plugItemHash: hash } = step;
    const plug: PlugRequest = { itemInstanceId: id, socketIndex, plugItemHash: hash };
    if (refusal.result.code !== PLUG_RULES_FAILED || refusal.retried || step.kind !== "armor" || step.clear || targets.costs[hash]) return refusal;
    const live = liveItem(id)?.sockets;
    const source = armor.get(id)?.find(s => s.plug === undefined && s.empty && s.empty !== hash &&
      live?.[s.index]?.plugHash === hash && !socketInactive(live[s.index]));
    if (!source?.empty) return refusal;
    const writeSource = async (plugItemHash: number) => {
      const out = await attemptWrite({ kind: "armor", itemInstanceId: id, socketIndex: source.index, plugItemHash });
      onProgress?.({ phase: "result", result: out.result });
      return out.result;
    };
    const cleared = await writeSource(source.empty);
    if (!cleared.ok) {
      return { retried: false, recoveryFailed: true, result: { ...cleared, ...plug } };
    }
    const moved = await attemptWrite(step);
    moved.retried = true;
    if (!moved.result.ok && !moved.result.unknown && liveItem(id)?.sockets[source.index]?.plugHash === source.empty) {
      const restored = await writeSource(hash);
      if (!restored.ok) {
        moved.recoveryFailed = true;
        const why = moved.result.blocked ? moved.result : restored; // What ends a set must survive.
        moved.result = { ...why, ...plug,
          message: `${why.message} Couldn't restore the original mod. Check the piece.` };
      }
    }
    return moved;
  }

  const outcomes: PlugOutcome[] = [];
  const settle = (index: number, outcome: PlugOutcome) => {
    outcomes[index] = outcome;
    onOutcome?.(outcome);
    onProgress?.({ phase: "result", result: outcome.result });
  };
  /** Each piece's last armor insert that will be attempted. */
  const lastArmor = new Map<string, number>();
  plan.plugs.forEach((p, i) => {
    if (p.kind === "armor" && !skipMessage(p)) lastArmor.set(p.itemInstanceId, i);
  });
  /** Armor inserts refused for energy, to try again once the piece's later inserts are in. */
  const deferred: { index: number; planned: PlannedPlug; outcome: PlugOutcome; landed: number }[] = [];
  for (const [index, planned] of plan.plugs.entries()) {
    const { itemInstanceId, socketIndex, plugItemHash } = planned;
    const plug: PlugRequest = { itemInstanceId, socketIndex, plugItemHash };
    const message = skipMessage(planned);
    if (message !== undefined) {
      onProgress?.({ phase: "start", plug });
      settle(index, { result: failed(plug, message), retried: false, skipped: true });
      continue;
    }
    const outcome = await attemptPlug(planned);
    if (policy.abortOnAmbiguous && (outcome.result.unknown || outcome.result.blocked)) {
      settle(index, outcome);
      break;
    }
    if (
      !outcome.result.ok &&
      outcome.result.code === PLUG_RULES_FAILED && !outcome.recoveryFailed &&
      planned.kind === "armor" &&
      planned.refill === undefined && // Retrying a clear after its refill would undo the final placement.
      (lastArmor.get(itemInstanceId) ?? -1) > index
    ) {
      deferred.push({ index, planned, outcome, landed: landed.get(itemInstanceId) ?? 0 });
      continue;
    }
    settle(index, outcome);
    if (waiting && planned === lastAspect) {
      const now = await fragmentsNow(planned, outcome.result.ok);
      plan.plugs.splice(index + 1, 0, ...now.added);
      const dropped = [...waiting, ...plan.inPlace.filter(p => inGroup(p, "fragment"))];
      onReplanned?.({ dropped, ...now, plugs: plan.plugs });
    }
  }
  for (const d of deferred) {
    // No other armor insert went in on the piece, so its energy is as it was: the answer would be too.
    if (outcomes.some(o => o.result.unknown || (policy.abortOnAmbiguous && o.result.blocked)) || (landed.get(d.planned.itemInstanceId) ?? 0) === d.landed) {
      settle(d.index, d.outcome);
      continue;
    }
    settle(d.index, { ...(await attemptPlug(d.planned)), deferred: true });
  }
  /** Settle a plug the first plan didn't have, or had and lost since. */
  const settleExtra = (plug: PlannedPlug, outcome: PlugOutcome, prior: number) => {
    if (prior < 0) plan.plugs.push(plug);
    settle(prior < 0 ? outcomes.length : prior, outcome);
  };
  const addStep = (plug: PlannedPlug) => onReplanned?.({ dropped: [], added: [asStep(plug)], inPlace: [], plugs: plan.plugs });
  const priorOutcome = (p: PlugRequest) => outcomes.findIndex(o => o?.result.itemInstanceId === p.itemInstanceId &&
    o.result.socketIndex === p.socketIndex && o.result.plugItemHash === p.plugItemHash);

  async function repairResidual() {
    // Reconcile the latest *whole* responses. A later insert can reveal a leftover
    // or displace a plug that was in place at the first read. One bounded repair
    // pass, with the same pacer: each plug once, planned from the latest state, so an
    // aspect repaired here still opens the sockets its fragments need.
    const residual = diff();
    const energyRefusal = (o: PlugOutcome) => o.result.code === PLUG_RULES_FAILED && !o.recoveryFailed;
    // A set never saves after a failure these repairs can't fix, so it stops here.
    if (policy.verify && (residual.fromSnapshot.length || residual.overEnergy.length ||
        !outcomes.every(o => o.result.ok || energyRefusal(o)))) return;
    const changed = new Set<string>();
    const key = (p: PlugRequest) => `${p.itemInstanceId}:${p.socketIndex}:${p.plugItemHash}`;
    const lost = new Set(residual.plugs.map(key));
    const tried = new Set<string>();
    const due = (p: PlannedPlug) => {
      if (tried.has(key(p)) || skipMessage(p) !== undefined) return false;
      const prior = outcomes[priorOutcome(p)];
      if (!prior) return true;
      // Nothing new to learn: the item can't be read, or the refusal would be the same.
      return prior.result.ok ? lost.has(key(p)) && !residual.fromSnapshot.includes(p.itemInstanceId)
        : energyRefusal(prior) && changed.has(p.itemInstanceId);
    };
    for (let p = residual.plugs.find(due); p; p = diff().plugs.find(due)) {
      tried.add(key(p));
      const index = priorOutcome(p);
      addStep(p);
      const outcome = await attemptPlug(p);
      settleExtra(p, outcome, index);
      if (outcome.result.ok) {
        changed.add(p.itemInstanceId);
        if (inGroup(p, "aspect")) await fragmentsNow(p, true);
      } else if (policy.verify) break;
    }
  }

  /** What Bungie still doesn't show in place, as failures. An earlier failure keeps its reason. */
  function reportMissing() {
    const left = diff();
    const closed = new Set(left.closed);
    for (const p of [...left.plugs, ...left.closed]) {
      const index = priorOutcome(p);
      if (index >= 0 && (!outcomes[index].result.ok || left.fromSnapshot.includes(p.itemInstanceId))) continue;
      const skipped = skipMessage(p);
      addStep(p);
      settleExtra(p, {
        result: failed(p, skipped ?? (closed.has(p) ? CLOSED_SOCKET_MESSAGE : DISPLACED_MESSAGE)),
        retried: false,
        ...(skipped !== undefined ? { skipped: true as const } : {}),
      }, index);
    }
  }

  await repairResidual();
  if (!policy.verify) reportMissing();
  // An equip or insert failure already blocks a direct save. Keep its specific error.
  const checkLook = policy.guardCosmetics && !equipFailed.size && outcomes.every(o => o.result.ok);
  const scope = policy.verify ? targets : checkLook
    ? { ...targets, items: targets.items.filter(t => t.kind === "cosmetic") }
    : undefined;
  const verificationError = scope && verificationProblem(scope, liveItem, diff(scope), armorWrites);
  const items: Record<string, LiveItem> = {};
  for (const [id, { item, socketsConfirmed, energyConfirmed }] of finalLive) {
    const socketsOnly = socketsConfirmed && !energyConfirmed;
    items[id] = compactLiveItem(socketsOnly ? { sockets: item.sockets } : item, socketsConfirmed);
  }
  return { plan, outcomes, items, ...(verificationError ? { verificationError } : {}) };
}
