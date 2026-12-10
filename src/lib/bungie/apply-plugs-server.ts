// The socket half of /api/bungie/apply-loadout: read each target item's live sockets,
// plan the inserts from them (apply-targets.ts), then run them one at a time, checking
// each stayed in before the next. A plug Bungie accepted that isn't in its socket (or
// can't be checked) gets one more try.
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
  NO_PROTECTED_PLUGS,
  planFromLive,
  type ApplyTargets,
  type ItemTarget,
  type LiveItem,
  type LivePlan,
  type PlannedPlug,
} from "../loadouts/apply-targets";

/** ItemInstances (energy) + ItemSockets (what's plugged). */
const LIVE_COMPONENTS = [300, 305] as DestinyComponentType[];

export const NOT_STUCK_MESSAGE =
  "Bungie accepted it, but it didn't stay in the socket — apply again";
export const UNCHECKED_MESSAGE =
  "Bungie accepted it, but couldn't show whether it went in — refresh your gear to check";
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

/** Trim Bungie's raw socket state to the `LiveItem` fields streamed back to the client. */
function compactLiveItem(item: LiveItem): LiveItem {
  return {
    sockets: item.sockets.map((s) => ({
      ...(s.plugHash !== undefined ? { plugHash: s.plugHash } : {}),
      ...(s.isVisible !== undefined ? { isVisible: s.isVisible } : {}),
      ...(s.isEnabled !== undefined ? { isEnabled: s.isEnabled } : {}),
    })),
    ...(item.energy ? { energy: item.energy } : {}),
    ...(item.confirmed ? { confirmed: true as const } : {}),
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
  /** Bungie's PlatformErrorCode, when an attempt failed with one. */
  code?: number;
  retried: boolean;
  /** Absent when the insert failed before anything could be checked, or was skipped. */
  checkedBy?: CheckedBy;
  /** Not attempted: the item's equip failed, or (fashion) the character no longer wears it. */
  skipped?: true;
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
    if (o.checkedBy) summary.checked[o.checkedBy]++;
    if (o.code !== undefined) summary.codes[o.code] = (summary.codes[o.code] ?? 0) + 1;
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

/** `item` without the `confirmed` mark: part of it may be out of date. */
function unconfirmed(item: LiveItem): LiveItem {
  if (!item.confirmed) return item;
  const out = { ...item };
  delete out.confirmed;
  return out;
}

/**
 * Plan and run the socket targets after equipping, given what the equips did (`equip`).
 * Each item is planned from `targets.known` when the client has a confirmed state for it
 * (an activity-set run's earlier slots), else from its live read. Inserts on an item
 * whose equip failed are reported as skipped, not attempted; so is fashion on a piece
 * the character no longer wears (a piece equipped by this request counts as worn, in
 * case the read lags the equip). Every item is read, so plugs already in place are
 * reported in place even on a skipped one. An armor insert refused for energy (1676) is
 * tried once more after the piece's later inserts, if any of them went in: a plan made
 * from a lagging read can free the energy too late. Outcomes come back in plan order,
 * one per planned insert, and through `onOutcome` as each settles.
 */
export async function applyPlugTargets({
  targets,
  membershipId,
  equip,
  liveData,
  onPlanned,
  onOutcome,
  onProgress,
  ...inserter
}: PlugInserterOptions & {
  targets: ApplyTargets;
  membershipId: string;
  /** One result per item this request staged and equipped. */
  equip: readonly ItemResult[];
  /** Pre-fetched live item reads (e.g. overlapped with `stageAndEquip`). */
  liveData?: LiveApplyData;
  onPlanned?: (plan: LivePlan) => void;
  onOutcome?: (outcome: PlugOutcome) => void;
  onProgress?: (event: PlugProgressEvent) => void;
}): Promise<{ plan: LivePlan; outcomes: PlugOutcome[]; items: Record<string, LiveItem> }> {
  const { http, membershipType, characterId } = inserter;
  const read = (ids: string[]) =>
    readLiveItems({ http, membershipType, membershipId, characterId, itemInstanceIds: ids });
  const { live, protectedPlugs } =
    liveData ?? (await readApplyLiveData({ http, membershipType, membershipId, characterId, targets }));
  const known = targets.known ?? {};
  const finalLive = new Map<string, LiveItem>(live);
  for (const [id, item] of Object.entries(known)) finalLive.set(id, { ...item, confirmed: true });
  const equipFailed = new Map(equip.flatMap((r) => (r.ok ? [] : [[r.itemInstanceId, r.message ?? "Equip failed"] as const])));
  const equipped = new Set(equip.flatMap((r) => (r.ok ? [r.itemInstanceId] : [])));
  /** What the plan starts from: the run's confirmed state when there is one, else the read. */
  const liveItem = (id: string): LiveItem | undefined => {
    const read = live.get(id);
    const item = known[id] ?? read;
    if (!item) return undefined;
    const worn = equipped.has(id) ? true : read?.worn;
    return worn === undefined ? item : { ...item, worn };
  };
  const plan = planFromLive(targets, liveItem, protectedPlugs);
  onPlanned?.(plan);

  /** Why a planned insert isn't attempted, if it isn't. */
  const skipMessage = (plug: PlannedPlug): string | undefined => {
    const failure = equipFailed.get(plug.itemInstanceId);
    if (failure !== undefined) return `Skipped — ${SKIPPED_ITEM[plug.kind]} wasn't equipped (${failure})`;
    return plug.notWorn ? NOT_WORN_MESSAGE : undefined;
  };

  const insert = plugInserter(inserter);
  /** Armor energy `prev` uses once `plug` replaces what its socket holds. */
  const energyAfter = (prev: LiveItem & { energy: NonNullable<LiveItem["energy"]> }, plug: PlannedPlug) => {
    const prevHash = prev.sockets[plug.socketIndex]?.plugHash ?? 0;
    const delta = (targets.costs[plug.plugItemHash] ?? 0) - (targets.costs[prevHash] ?? 0);
    return { ...prev.energy, used: Math.max(0, Math.min(prev.energy.capacity, prev.energy.used + delta)) };
  };
  /**
   * Record the item's state once `plug` is in. Never pair updated sockets with stale
   * energy: when Bungie leaves energy out, work it out from the plug's cost if the last
   * state was confirmed, else re-read the item. A state is confirmed only when it comes
   * from the insert's own answer (or exactly from a confirmed one); a re-read or a 1679
   * that the last state didn't expect leaves it unconfirmed, so it isn't sent back as known.
   */
  const recordLive = async (plug: PlannedPlug, checked: { by: CheckedBy; item?: LiveItem }) => {
    const id = plug.itemInstanceId;
    const prev = finalLive.get(id);
    const updated = checked.item;
    const fromInsert = checked.by === "response";
    if (updated) {
      if (updated.energy || !prev?.energy) {
        const exact = fromInsert && (updated.energy !== undefined || plug.kind !== "armor");
        finalLive.set(id, exact ? { ...updated, confirmed: true } : updated);
        return;
      }
      if (plug.kind !== "armor") {
        // The energy is carried over, so it is only as sure as the last state.
        const exact = fromInsert && prev.confirmed;
        finalLive.set(id, { ...updated, energy: prev.energy, ...(exact ? { confirmed: true as const } : {}) });
        return;
      }
      if (fromInsert && prev.confirmed) {
        finalLive.set(id, { ...updated, energy: energyAfter({ ...prev, energy: prev.energy }, plug), confirmed: true });
        return;
      }
      const fresh = (await read([id])).get(id);
      if (fresh?.energy) {
        finalLive.set(id, fresh);
        return;
      }
      finalLive.set(id, { ...updated, energy: energyAfter({ ...prev, energy: prev.energy }, plug) });
      return;
    }
    if (!prev) return;
    // Bungie said the plug was already there.
    if ((prev.sockets[plug.socketIndex]?.plugHash ?? 0) === plug.plugItemHash) return;
    // The last state was out of date for this socket, so maybe for others too.
    const sockets = [...prev.sockets];
    sockets[plug.socketIndex] = { ...sockets[plug.socketIndex], plugHash: plug.plugItemHash };
    if (plug.kind === "armor" && prev.energy) {
      const fresh = (await read([id])).get(id);
      if (fresh?.energy) {
        finalLive.set(id, fresh);
        return;
      }
      finalLive.set(id, { ...unconfirmed(prev), sockets, energy: energyAfter({ ...prev, energy: prev.energy }, plug) });
      return;
    }
    finalLive.set(id, { ...unconfirmed(prev), sockets });
  };
  /** Is the plug in after an insert Bungie accepted? `inPlace` undefined: it can't be told. */
  const check = async (
    plug: PlugRequest,
    attempt: Extract<PlugAttempt, { ok: true }>,
  ): Promise<{ inPlace?: boolean; by: CheckedBy; item?: LiveItem }> => {
    if (attempt.alreadyThere) return { inPlace: true, by: "already" };
    const fromRes = liveItemFrom(attempt.response?.item);
    if (fromRes) return { inPlace: holds(fromRes, plug), by: "response", item: fromRes };
    const item = (await read([plug.itemInstanceId])).get(plug.itemInstanceId);
    if (!item) return { by: "unchecked" };
    return { inPlace: holds(item, plug), by: "reread", item };
  };
  const failed = (plug: PlugRequest, message: string): PlugResult => ({ ...plug, ok: false, message });
  /** Inserts that went in, per item: whether a deferred one has a reason to go again. */
  const landed = new Map<string, number>();

  /** Insert, check, and (once) retry one plug: done before the next, which may depend on it. */
  const attemptPlug = async (planned: PlannedPlug): Promise<PlugOutcome> => {
    const { itemInstanceId, socketIndex, plugItemHash } = planned;
    const plug: PlugRequest = { itemInstanceId, socketIndex, plugItemHash };
    const start = () => onProgress?.({ phase: "start", plug });
    const settled = async (outcome: PlugOutcome, checked: { by: CheckedBy; item?: LiveItem }) => {
      await recordLive(planned, checked);
      landed.set(itemInstanceId, (landed.get(itemInstanceId) ?? 0) + 1);
      return outcome;
    };
    const first = await insert(plug, start);
    if (!first.ok) return { result: failed(plug, first.message), code: first.code, retried: false };
    const before = await check(plug, first);
    if (before.inPlace) return settled({ result: { ...plug, ok: true }, retried: false, checkedBy: before.by }, before);

    const second = await insert(plug, start);
    if (!second.ok) {
      // A retry that couldn't go out (out of time, throttled) says nothing about the first try.
      const message = before.inPlace === undefined ? UNCHECKED_MESSAGE : second.message;
      return { result: failed(plug, message), code: second.code, retried: true, checkedBy: before.by };
    }
    const after = await check(plug, second);
    if (after.inPlace) return settled({ result: { ...plug, ok: true }, retried: true, checkedBy: after.by }, after);
    const message = after.inPlace === false ? NOT_STUCK_MESSAGE : UNCHECKED_MESSAGE;
    return { result: failed(plug, message), retried: true, checkedBy: after.by };
  };

  const outcomes: PlugOutcome[] = [];
  const settle = (index: number, outcome: PlugOutcome) => {
    outcomes[index] = outcome;
    onOutcome?.(outcome);
    onProgress?.({ phase: "result", result: outcome.result });
  };
  /** Armor inserts refused for energy, to try again once the piece's later inserts are in. */
  const deferred: { index: number; planned: PlannedPlug; outcome: PlugOutcome; landed: number }[] = [];
  const laterOnSameItem = (index: number) =>
    plan.plugs.some((p, i) => i > index && p.itemInstanceId === plan.plugs[index].itemInstanceId && !skipMessage(p));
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
    if (
      !outcome.result.ok &&
      outcome.code === PLUG_RULES_FAILED &&
      planned.kind === "armor" &&
      laterOnSameItem(index)
    ) {
      deferred.push({ index, planned, outcome, landed: landed.get(itemInstanceId) ?? 0 });
      continue;
    }
    settle(index, outcome);
  }
  for (const d of deferred) {
    // Nothing else went in on the piece, so its energy is as it was: the answer would be too.
    if ((landed.get(d.planned.itemInstanceId) ?? 0) === d.landed) {
      settle(d.index, d.outcome);
      continue;
    }
    const again = await attemptPlug(d.planned);
    settle(d.index, { ...again, retried: true });
  }
  const items: Record<string, LiveItem> = {};
  for (const [id, item] of finalLive) items[id] = compactLiveItem(item);
  return { plan, outcomes, items };
}
