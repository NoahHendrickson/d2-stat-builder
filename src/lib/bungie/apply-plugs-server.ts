// The socket half of /api/bungie/apply-loadout: read each target item's live sockets,
// plan the inserts from them (apply-targets.ts), then run them one at a time, checking
// each stayed in before the next. A plug Bungie accepted that isn't in its socket (or
// can't be checked) gets one more try.
import type { HttpClient } from "bungie-api-ts/http";
import {
  getItem,
  type BungieMembershipType,
  type DestinyComponentType,
  type DestinyItemChangeResponse,
  type DestinyItemResponse,
} from "bungie-api-ts/destiny2";
import { BungieHttpError } from "./http";
import { protectedPlugHashes } from "./protected-plugs";
import { withThrottleRetry } from "./throttle";
import {
  plugInserter,
  type LiveItemSnapshot,
  type PlugAttempt,
  type PlugInserterOptions,
  type PlugProgressEvent,
  type PlugRequest,
  type ItemResult,
  type PlugResult,
} from "./equip-server";
import { visiblePlug } from "../armory/equipped-subclass";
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

/** The plug an insert's answer shows in `socketIndex`; undefined when it doesn't say. */
export function plugInResponse(
  response: DestinyItemChangeResponse | undefined,
  socketIndex: number,
): number | undefined {
  const item = liveItemFrom(response?.item);
  if (!item) return undefined;
  return item.sockets[socketIndex]?.plugHash ?? 0;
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
 * Read every target item's live sockets (and Bungie's protected plugs when fashion is
 * present), in parallel. Safe to start concurrently with `stageAndEquip`: transfers and
 * equips never change an item's sockets or energy.
 */
export async function readApplyLiveData({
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
}): Promise<LiveApplyData> {
  const [live, protectedPlugs] = await Promise.all([
    readLiveItems({
      http,
      membershipType,
      membershipId,
      characterId,
      itemInstanceIds: targets.items.map((t) => t.itemInstanceId),
    }),
    targets.items.some((t) => t.kind === "cosmetic") ? protectedPlugHashes(http) : NO_PROTECTED_PLUGS,
  ]);
  return { live, protectedPlugs };
}

/** Serialize each target item's final live sockets/energy for the client's local armory state. */
function snapshotLiveItems(
  targets: ApplyTargets,
  finalLive: ReadonlyMap<string, LiveItem>,
): Record<string, LiveItemSnapshot> {
  const out: Record<string, LiveItemSnapshot> = {};
  for (const target of targets.items) {
    if (target.itemInstanceId in out) continue;
    const item = finalLive.get(target.itemInstanceId);
    if (!item) continue;
    const sockets: Record<number, number> = {};
    if (target.kind === "subclass") {
      item.sockets.forEach((s, i) => {
        const plug = visiblePlug(s);
        if (plug) sockets[i] = plug;
      });
    } else if (target.kind === "artifact") {
      for (const s of target.sockets) {
        const plug = item.sockets[s.index]?.plugHash;
        if (plug && plug !== s.empty) sockets[s.index] = plug;
      }
    } else {
      item.sockets.forEach((s, i) => {
        if (s?.plugHash) sockets[i] = s.plugHash;
      });
    }
    out[target.itemInstanceId] = {
      sockets,
      ...(item.energy ? { energy: item.energy } : {}),
    };
  }
  return out;
}

/**
 * Plan and run the socket targets after equipping, given what the equips did (`equip`).
 * Inserts on an item whose equip failed are reported as skipped, not attempted; so is
 * fashion on a piece the character no longer wears (a piece equipped by this request
 * counts as worn, in case the read lags the equip). Every item is read, so plugs already
 * in place are reported in place even on a skipped one. Outcomes come back (and through
 * `onOutcome`, as each settles) in plan order: one per planned insert.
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
}): Promise<{ plan: LivePlan; outcomes: PlugOutcome[]; items: Record<string, LiveItemSnapshot> }> {
  const { http, membershipType, characterId } = inserter;
  const read = (ids: string[]) =>
    readLiveItems({ http, membershipType, membershipId, characterId, itemInstanceIds: ids });
  const { live, protectedPlugs } =
    liveData ?? (await readApplyLiveData({ http, membershipType, membershipId, characterId, targets }));
  const finalLive = new Map<string, LiveItem>(live);
  const equipFailed = new Map(equip.flatMap((r) => (r.ok ? [] : [[r.itemInstanceId, r.message ?? "Equip failed"] as const])));
  const equipped = new Set(equip.flatMap((r) => (r.ok ? [r.itemInstanceId] : [])));
  const liveItem = (id: string) => {
    const item = live.get(id);
    return item && equipped.has(id) ? { ...item, worn: true } : item;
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
  /** Record the latest confirmed live item state after a successful insert. */
  const recordLive = (plug: PlugRequest, updated?: LiveItem) => {
    if (updated) {
      finalLive.set(plug.itemInstanceId, updated);
      return;
    }
    const prev = finalLive.get(plug.itemInstanceId);
    if (!prev) return;
    const sockets = [...prev.sockets];
    sockets[plug.socketIndex] = { ...sockets[plug.socketIndex], plugHash: plug.plugItemHash };
    finalLive.set(plug.itemInstanceId, { ...prev, sockets });
  };
  /** Is the plug in after an insert Bungie accepted? `inPlace` undefined: it can't be told. */
  const check = async (
    plug: PlugRequest,
    attempt: Extract<PlugAttempt, { ok: true }>,
  ): Promise<{ inPlace?: boolean; by: CheckedBy; item?: LiveItem }> => {
    if (attempt.alreadyThere) return { inPlace: true, by: "already" };
    const fromRes = liveItemFrom(attempt.response?.item);
    if (fromRes) {
      const seen = fromRes.sockets[plug.socketIndex]?.plugHash ?? 0;
      return { inPlace: seen === plug.plugItemHash, by: "response", item: fromRes };
    }
    const item = (await read([plug.itemInstanceId])).get(plug.itemInstanceId);
    if (!item) return { by: "unchecked" };
    return { inPlace: (item.sockets[plug.socketIndex]?.plugHash ?? 0) === plug.plugItemHash, by: "reread", item };
  };
  const failed = (plug: PlugRequest, message: string): PlugResult => ({ ...plug, ok: false, message });

  /** Insert, check, and (once) retry one plug: done before the next, which may depend on it. */
  const attemptPlug = async (plug: PlugRequest): Promise<PlugOutcome> => {
    const start = () => onProgress?.({ phase: "start", plug });
    const first = await insert(plug, start);
    if (!first.ok) return { result: failed(plug, first.message), code: first.code, retried: false };
    const before = await check(plug, first);
    if (before.inPlace) {
      recordLive(plug, before.item);
      return { result: { ...plug, ok: true }, retried: false, checkedBy: before.by };
    }

    const second = await insert(plug, start);
    if (!second.ok) {
      // A retry that couldn't go out (out of time, throttled) says nothing about the first try.
      const message = before.inPlace === undefined ? UNCHECKED_MESSAGE : second.message;
      return { result: failed(plug, message), code: second.code, retried: true, checkedBy: before.by };
    }
    const after = await check(plug, second);
    if (after.inPlace) {
      recordLive(plug, after.item);
      return { result: { ...plug, ok: true }, retried: true, checkedBy: after.by };
    }
    const message = after.inPlace === false ? NOT_STUCK_MESSAGE : UNCHECKED_MESSAGE;
    return { result: failed(plug, message), retried: true, checkedBy: after.by };
  };

  const outcomes: PlugOutcome[] = [];
  for (const planned of plan.plugs) {
    const { itemInstanceId, socketIndex, plugItemHash } = planned;
    const plug: PlugRequest = { itemInstanceId, socketIndex, plugItemHash };
    const message = skipMessage(planned);
    let outcome: PlugOutcome;
    if (message === undefined) outcome = await attemptPlug(plug);
    else {
      onProgress?.({ phase: "start", plug });
      outcome = { result: failed(plug, message), retried: false, skipped: true };
    }
    outcomes.push(outcome);
    onOutcome?.(outcome);
    onProgress?.({ phase: "result", result: outcome.result });
  }
  return { plan, outcomes, items: snapshotLiveItems(targets, finalLive) };
}
