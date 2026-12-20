// The socket half of /api/bungie/apply-loadout: read each target item's live sockets,
// plan the inserts from them (apply-targets.ts), then run them one at a time, checking
// each stayed in before the next. A plug Bungie accepted that isn't in its socket (or
// can't be checked) gets one more try.
import { SINGLE_APPLY, type ApplyPolicy } from "../loadouts/apply-policy";
import type { HttpClient } from "bungie-api-ts/http";
import {
  getItem,
  type BungieMembershipType,
  type DestinyComponentType,
  type DestinyItemResponse,
} from "bungie-api-ts/destiny2";
import { BungieHttpError } from "./http";
import { holds, trackLiveItems, type CheckedBy } from "./live-items";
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
  plugKey,
  verificationProblem,
  type ApplyTargets,
  type ArmorTarget,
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

/** One planned insert, settled. */
export interface PlugOutcome {
  result: PlugResult;
  retried: boolean;
  /** Absent when the insert failed before anything could be checked, or was skipped. */
  checkedBy?: CheckedBy;
  /**
   * Not attempted: the item's equip failed, (fashion) the character no longer wears it, or
   * the subclass has no open socket for it.
   */
  skipped?: true;
  /** An armor insert refused for energy (1676) at first and tried again after the piece's later ones. */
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
  /** Planned but not attempted (see `PlugOutcome.skipped`). */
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
/** How long to let Bungie catch up before the last look at sockets an aspect should have opened. */
const REOPEN_WAIT_MS = 1500;

/**
 * Plan and run the socket targets after equipping, given what the equips did (`equip`).
 * Items with a state in `liveData.known` (confirmed by an activity-set run's earlier
 * slots) are planned from it rather than their read. Inserts on an item whose equip failed
 * are reported as skipped, not attempted; so is fashion on a piece the character no longer
 * wears (a piece equipped by this request counts as worn, in case the read lags the equip).
 * Every item is read, so plugs already in place are reported in place even on a skipped
 * one. Aspects decide which fragment sockets are open, so when aspects change, the
 * fragments are planned again from the last aspect's answer.
 *
 * At the end the live sockets are compared with the targets once more. One pass repairs
 * what differs, including an armor insert refused for energy (1676) that the piece's later
 * ones may have made room for; its step stays active on the apply card until then. What
 * still isn't there becomes a failed outcome (a set reports its `verificationError`
 * instead). Outcomes come back in plan order, one per planned insert.
 */
export async function applyPlugTargets({
  targets,
  policy = SINGLE_APPLY,
  membershipId,
  equip,
  liveData,
  onPlanned,
  onEnergyReread,
  outcomes = new Map(),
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
  /** Called before any insert, and with the whole plan again whenever it changes. */
  onPlanned?: (plan: Omit<LivePlan, "plugs"> & { plugs: Omit<PlannedPlug, "refill">[] }) => void;
  onEnergyReread?: () => void;
  /** Filled by `plugKey` as each insert settles, so a caller still has them if this throws. */
  outcomes?: Map<string, PlugOutcome>;
  onProgress?: (event: PlugProgressEvent) => void;
}): Promise<{ verificationError?: string; plan: LivePlan; outcomes: PlugOutcome[]; items: Record<string, LiveItem> }> {
  const { http, membershipType, characterId } = inserter;
  const read = (ids: string[]) =>
    readLiveItems({ http, membershipType, membershipId, characterId, itemInstanceIds: ids });
  const data = liveData ?? (await readApplyLiveData({ http, membershipType, membershipId, characterId, targets }));
  const live = trackLiveItems({
    targets, live: data.live, known: data.known, preferReceipts: policy.preferReceipts, onEnergyReread,
    read: async (id) => (await read([id])).get(id),
  });
  const equipFailed = new Map(equip.flatMap((r) => (r.ok ? [] : [[r.itemInstanceId, r.message ?? "Equip failed"] as const])));
  const equipped = new Set(equip.flatMap((r) => (r.ok ? [r.itemInstanceId] : [])));
  const liveItem = (id: string) => {
    const item = live.get(id);
    return item && equipped.has(id) ? { ...item, worn: true } : item;
  };
  const diff = (scope = targets) => planFromLive(scope, liveItem, data.protectedPlugs, policy);
  /** The plan as it stands: repairs join it, and fragments are planned again after the aspects. */
  const plan = diff();
  const sendPlan = () => onPlanned?.({ ...plan, plugs: plan.plugs.map((p) => {
    const { refill, ...step } = p; // Keep the temporary clear marker out of the progress stream.
    return refill === undefined ? p : step;
  }) });
  sendPlan();

  /** Why a planned insert isn't attempted, if it isn't. */
  const skipMessage = (plug: PlugRequest & Pick<PlannedPlug, "kind" | "notWorn">): string | undefined => {
    const failure = equipFailed.get(plug.itemInstanceId);
    if (failure !== undefined) return `Skipped — ${SKIPPED_ITEM[plug.kind]} wasn't equipped (${failure})`;
    return plug.notWorn ? NOT_WORN_MESSAGE : undefined;
  };

  const insert = plugInserter(inserter);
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
  const failed = ({ itemInstanceId, socketIndex, plugItemHash }: PlugRequest, message: string): PlugResult =>
    ({ itemInstanceId, socketIndex, plugItemHash, ok: false, message });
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
    if (!first.ok && first.unknown) live.doubt(itemInstanceId);
    if (!first.ok) return { result: { ...plug, ...first }, retried: false };
    const before = await check(planned, first);
    if (before.inPlace) {
      await live.record(planned, before);
      return { result: { ...plug, ok: true }, retried: false, checkedBy: before.by };
    }

    const hiddenArmor = policy.verify && planned.kind === "armor" && before.item?.sockets[socketIndex]?.isVisible === false;
    if (hiddenArmor || (policy.guardCosmetics && planned.kind === "cosmetic") || (policy.abortOnAmbiguous && before.inPlace === undefined)) {
      live.doubt(itemInstanceId);
      return { result: failed(plug, hiddenArmor ? HIDDEN_ARMOR : UNCHECKED_MESSAGE), retried: false, checkedBy: before.by };
    }
    const second = await insert(plug, start);
    if (!second.ok) {
      live.doubt(itemInstanceId);
      // A retry that couldn't go out (out of time, throttled) says nothing about the first try.
      const message = before.inPlace === undefined ? UNCHECKED_MESSAGE : second.message;
      return { result: { ...plug, ...second, message }, retried: true, checkedBy: before.by };
    }
    const after = await check(planned, second);
    if (after.inPlace) {
      await live.record(planned, after);
      return { result: { ...plug, ok: true }, retried: true, checkedBy: after.by };
    }
    live.doubt(itemInstanceId);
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
    const sockets = liveItem(id)?.sockets;
    const source = targets.items.find((t): t is ArmorTarget => t.kind === "armor" && t.itemInstanceId === id)?.sockets.find(s =>
      s.plug === undefined && s.empty && s.empty !== hash &&
      sockets?.[s.index]?.plugHash === hash && !socketInactive(sockets[s.index]));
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

  /** Refused inserts the card shows as still running, until the repair pass has had its try. */
  const held = new Set<string>();
  const settle = (plug: PlugRequest, outcome: PlugOutcome, hold = false) => {
    const key = plugKey(plug);
    outcomes.set(key, outcome);
    if (hold) held.add(key);
    else {
      held.delete(key);
      onProgress?.({ phase: "result", result: outcome.result });
    }
  };
  /** Each energy refusal (1676), with how many inserts had gone in on its item by then. */
  const refusedAt = new Map<string, number>();
  const attempt = async (plug: PlannedPlug) => {
    const outcome = await attemptPlug(plug);
    if (outcome.result.code === PLUG_RULES_FAILED && !outcome.recoveryFailed) refusedAt.set(plugKey(plug), live.writes(plug.itemInstanceId));
    else refusedAt.delete(plugKey(plug));
    return outcome;
  };

  const subclass = targets.items.find(t => t.kind === "subclass");
  const inGroup = (kind: "aspect" | "fragment", at: Pick<PlugRequest, "itemInstanceId" | "socketIndex">) =>
    at.itemInstanceId === subclass?.itemInstanceId && subclass.groups.some(g => g.kind === kind &&
      at.socketIndex >= g.start && at.socketIndex < g.start + g.count);
  let aspectsChanged = false;
  /**
   * Look again at the fragment sockets that still read as closed after an aspect went in:
   * Bungie may be behind its own insert.
   */
  const reopenFragments = async (waitMs = 0) => {
    if (!aspectsChanged || !subclass || Date.now() >= (inserter.deadline ?? Infinity)) return;
    const { itemInstanceId } = subclass;
    const isFragment = (socketIndex: number) => inGroup("fragment", { itemInstanceId, socketIndex });
    if (!live.get(itemInstanceId)?.sockets.some((s, i) => socketInactive(s) && isFragment(i))) return;
    if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
    await live.reopen(itemInstanceId, isFragment);
  };

  /** Run `plugs` in order. False: the set has to stop here. */
  async function runAll(plugs: readonly PlannedPlug[]): Promise<boolean> {
    for (const [i, plug] of plugs.entries()) {
      const message = skipMessage(plug);
      if (message !== undefined) {
        const { itemInstanceId, socketIndex, plugItemHash } = plug;
        onProgress?.({ phase: "start", plug: { itemInstanceId, socketIndex, plugItemHash } });
        settle(plug, { result: failed(plug, message), retried: false, skipped: true });
        continue;
      }
      const outcome = await attempt(plug);
      settle(plug, outcome, refusedAt.has(plugKey(plug)) && plug.kind === "armor" &&
        plugs.slice(i + 1).some(p => p.kind === "armor" && p.itemInstanceId === plug.itemInstanceId));
      if (outcome.result.ok && inGroup("aspect", plug)) aspectsChanged = true;
      if (policy.abortOnAmbiguous && (outcome.result.unknown || outcome.result.blocked)) return false;
    }
    return true;
  }

  async function runPlan() {
    // Aspects open and close fragment sockets, so the fragments are planned after the last one.
    const isFragment = (p: PlugRequest) => inGroup("fragment", p);
    const afterAspects = plan.plugs.findLastIndex(p => inGroup("aspect", p)) + 1;
    const first = plan.plugs.slice(0, afterAspects).filter(p => !isFragment(p));
    if (!(await runAll(first))) return;
    const rest = plan.plugs.filter(p => !first.includes(p));
    if (!aspectsChanged) {
      await runAll(rest);
      return;
    }
    await reopenFragments();
    const now = diff();
    const fragments = now.plugs.filter(isFragment);
    const others = rest.filter(p => !isFragment(p));
    plan.plugs = [...first, ...fragments, ...others];
    plan.inPlace = [...plan.inPlace.filter(p => !isFragment(p)), ...now.inPlace.filter(isFragment)];
    sendPlan();
    await runAll([...fragments, ...others]);
  }

  /** Put a plug the plan lacks, or had in place and lost since, among the inserts. */
  const addToPlan = (plug: PlannedPlug) => {
    const key = plugKey(plug);
    if (plan.plugs.some(p => plugKey(p) === key)) return;
    plan.plugs.push(plug);
    plan.inPlace = plan.inPlace.filter(p => plugKey(p) !== key);
    sendPlan();
  };

  /**
   * Reconcile the latest *whole* responses: a later insert can free the energy an earlier one
   * was refused for, reveal a leftover, or displace a plug that was in place at the first
   * read. One bounded pass with the same pacer: each plug once, planned from the latest
   * state, so an aspect repaired here still opens the sockets its fragments need.
   */
  async function repairResidual() {
    // A set never saves after a failure these repairs can't fix, so it stops here.
    if (policy.verify && [...outcomes].some(([key, o]) => !o.result.ok && !refusedAt.has(key))) return;
    await reopenFragments(REOPEN_WAIT_MS);
    const residual = diff();
    if (policy.verify && (residual.fromSnapshot.length || residual.overEnergy.length)) return;
    const lost = new Set(residual.plugs.map(plugKey));
    const tried = new Set<string>();
    const due = (p: PlannedPlug) => {
      const key = plugKey(p);
      if (tried.has(key) || skipMessage(p) !== undefined) return false;
      const prior = outcomes.get(key);
      if (!prior) return true;
      // Nothing new to learn: the item can't be read, or the refusal would be the same.
      if (prior.result.ok) return lost.has(key) && !residual.fromSnapshot.includes(p.itemInstanceId);
      return live.writes(p.itemInstanceId) > (refusedAt.get(key) ?? Infinity) && ![...outcomes.values()].some(o => o.result.unknown);
    };
    for (let plug = residual.plugs.find(due); plug; plug = diff().plugs.find(due)) {
      const key = plugKey(plug);
      tried.add(key);
      addToPlan(plug);
      const deferred = held.has(key);
      const outcome = await attempt(plug);
      settle(plug, deferred ? { ...outcome, deferred } : outcome);
      if (!outcome.result.ok) {
        if (policy.verify) break;
      } else if (inGroup("aspect", plug)) {
        aspectsChanged = true;
        await reopenFragments(REOPEN_WAIT_MS); // The last look its fragments get.
      }
    }
  }

  /** What Bungie still doesn't show in place, as failures. An earlier failure keeps its reason. */
  function reportMissing() {
    const left = diff();
    for (const plug of left.plugs) {
      const prior = outcomes.get(plugKey(plug));
      if (prior && (!prior.result.ok || left.fromSnapshot.includes(plug.itemInstanceId))) continue;
      addToPlan(plug);
      settle(plug, { result: failed(plug, DISPLACED_MESSAGE), retried: false });
    }
    for (const plug of left.closed) {
      // One that's in there had an open socket, whatever the answer still shows.
      const prior = outcomes.get(plugKey(plug));
      if (prior && (!prior.result.ok || holds(live.get(plug.itemInstanceId)!, plug))) continue;
      const step = { ...plug, kind: "subclass" as const };
      addToPlan(step);
      settle(plug, { result: failed(plug, skipMessage(step) ?? CLOSED_SOCKET_MESSAGE), retried: false, skipped: true });
    }
  }

  await runPlan();
  await repairResidual();
  for (const key of held) onProgress?.({ phase: "result", result: outcomes.get(key)!.result });
  if (!policy.verify) reportMissing();
  const settled = plan.plugs.flatMap(p => outcomes.get(plugKey(p)) ?? []);
  // An equip or insert failure already blocks a direct save. Keep its specific error.
  const checkLook = policy.guardCosmetics && !equipFailed.size && settled.every(o => o.result.ok);
  const scope = policy.verify ? targets : checkLook
    ? { ...targets, items: targets.items.filter(t => t.kind === "cosmetic") }
    : undefined;
  const verificationError = scope && verificationProblem(scope, liveItem, diff(scope), live.armorWrites);
  return { plan, outcomes: settled, items: live.states(), ...(verificationError ? { verificationError } : {}) };
}
