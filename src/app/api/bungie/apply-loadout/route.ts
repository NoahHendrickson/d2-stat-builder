import { policyFor, type SetSlotIntent } from "@/lib/loadouts/apply-policy";
import { NextResponse } from "next/server";
import { createBungieHttp, BungieHttpError } from "@/lib/bungie/http";
import { parseApplyTargets, parseEquipItems, parseKnownItems, parseSpares } from "@/lib/bungie/equip-route";
import { isBungieId } from "@/lib/bungie/ids";
import { parseSnapshotRequest, type SnapshotRequest } from "@/lib/bungie/ingame-loadouts";
import {
  applyPlugTargets,
  rereadMissingLiveItems,
  startApplyLiveData,
  summarize,
  type PlugOutcome,
  type PlugSummary,
} from "@/lib/bungie/apply-plugs-server";
import type { ApplyTargets, LiveItem, LivePlan } from "@/lib/loadouts/apply-targets";
import type { EquipItemState, SpareItems } from "@/lib/bungie/equip-plan";
import {
  ApplyCancelledError,
  stageAndEquip,
  type ApplyStreamEvent,
} from "@/lib/bungie/equip-server";
import { THROTTLE_CODES } from "@/lib/bungie/throttle";
import { snapshotAfterApply } from "@/lib/bungie/snapshot-after-apply";
import { getValidAccessToken, readUser } from "@/lib/bungie/session";
import { rejectCrossSite } from "@/lib/http/same-origin";
import { watchApplyCancel } from "@/lib/loadouts/apply-cancel";
import { isApplyCancelled, isApplyId } from "@/lib/loadouts/apply-cancel-store";

/**
 * A full apply is long: up to 11 items × (2 vault hops + up to 3 spares vaulted, each
 * followed by a retry) transfers at 110 ms start-to-start spacing, overlapped with
 * parallel live-socket reads (missing items re-read after staging), plus a character-
 * inventory read when the live fallback runs, then every plug one at a time. Bungie often
 * takes ~2 s to answer each plug insert, so a big loadout (armor mods, subclass, artifact)
 * runs well past a minute. At 60 s Vercel killed the stream mid-way and the last mods were
 * never sent (10 of 49 production applies on 2026-10-31/11-01). 300 s is within the
 * Pro plan's Fluid limit, and the time is spent waiting on Bungie, so it costs little.
 */
export const maxDuration = 300;
/**
 * No plug insert starts later than this into the request. One insert can still take
 * ~16 s (three ~2 s attempts with two 5 s throttle waits), so this leaves room for it to
 * finish and for `done` to report the rest as not attempted, instead of the stream being
 * killed with no word on which plugs never went out. When a snapshot is also requested,
 * `snapshotAfterApply` checks the remaining budget and skips itself if too little is left
 * so `done` still lands cleanly.
 */
const PLUG_DEADLINE_MS = (maxDuration - 30) * 1000;
const STREAM_DEADLINE_MS = (maxDuration - 10) * 1000;

/**
 * 5 armor + 1 subclass + 3 weapons + 1 legendary weapon swapped in to free the exotic
 * slot + the artifact.
 */
const MAX_ITEMS = 11;
/**
 * Socket targets: 5 armor (mods) + 5 cosmetic (fashion, on the same pieces) + the
 * subclass + the artifact, with a little room.
 */
const MAX_TARGETS = 14;

interface ApplyRequestBody {
  characterId: string;
  /** Armor, weapons, and the subclass item to stage + equip. May be empty when only plugs change. */
  items: EquipItemState[];
  /**
   * The state each item's sockets should end in. The server reads the items' live
   * sockets overlapping staging (re-reading any missing item afterward) and works out
   * the inserts itself (see apply-targets.ts).
   */
  targets: ApplyTargets;
  /** Same-slot pieces the server may vault when a character's slot is full. */
  spares: SpareItems;
  /** Present only for activity sets. Includes matches and later slots. */
  policy?: SetSlotIntent;
  /**
   * Target items' states an activity-set run confirmed in its earlier slots. Planned from
   * instead of their GetItem reads, which can lag those slots' inserts.
   */
  known?: Record<string, LiveItem>;
  /** Client-made id the Cancel button flags (apply-loadout/cancel); none means no cancel. */
  applyId?: string;
  /**
   * Optional in-game slot to snapshot once every equip and plug lands. Running it here
   * avoids a second browser↔server round trip and keeps the pre-snapshot wait off
   * browser timers (which background tabs throttle).
   */
  snapshot?: SnapshotRequest;
}

/**
 * A page loaded before targets replaced the client-planned `plugs` list (2026-11-14)
 * still sends that list. It gets told to refresh rather than a bare "Invalid request".
 */
const STALE_PAGE_MESSAGE = "This page is out of date — refresh it and apply again";

function parseBody(body: unknown): ApplyRequestBody | null {
  const b = body as Partial<ApplyRequestBody> | null;
  if (!b || !isBungieId(b.characterId)) return null;
  const items = parseEquipItems(b.items ?? [], { min: 0, max: MAX_ITEMS });
  const targets = parseApplyTargets(b.targets, { maxItems: MAX_TARGETS });
  const spares = parseSpares(b.spares);
  if (!items || !targets || !spares) return null;
  const known = parseKnownItems(b.known, new Set(targets.items.map((t) => t.itemInstanceId)));
  if (known === null) return null;
  if (items.length === 0 && targets.items.length === 0 && !b.snapshot) return null;
  if (b.applyId !== undefined && !isApplyId(b.applyId)) return null;
  let snapshot: SnapshotRequest | undefined;
  if (b.snapshot !== undefined) {
    const parsed = parseSnapshotRequest(b.snapshot);
    if (!parsed || parsed.characterId !== b.characterId) return null;
    snapshot = parsed;
  }
  if ("reserved" in b || "worn" in b) return null; // never downgrade an older set request to a single apply
  if (b.policy !== undefined) {
    if (b.policy?.kind !== "set-slot") return null;
    for (const ids of [b.policy.reserved, b.policy.worn]) {
      if (!Array.isArray(ids) || ids.length > 128 || !ids.every(isBungieId)) return null;
    }
  }
  return { characterId: b.characterId, items, targets, spares, policy: b.policy, applyId: b.applyId, snapshot, ...(known ? { known } : {}) };
}

type ApplyOutcomeKind = "done" | "cancelled" | "error";

/**
 * One line per apply, for reading apply health in the logs: counts, error codes and plug
 * hashes only — nothing that names the player.
 */
function logApply(line: {
  outcome: ApplyOutcomeKind;
  ms: number;
  kind: "set" | "save" | "equip" | "outfit";
  timing: ReturnType<typeof applyTiming>["totals"];
  equip: { ok: number; failed: number; codes?: Record<number, number> };
  /** PlatformErrorCode that refused the slot save, or ended the apply. */
  code?: number;
  plugs?: PlugSummary;
}) {
  console.info(`[apply-loadout] ${JSON.stringify(line)}`);
}

/** Fixed categories only. Paths can contain membership and item ids.
 * HTTP times sum attempts (including parallel reads), phases measure wall time. */
function applyTiming() {
  const totals = {
    prepareMs: 0, plugsMs: 0, snapshotMs: 0,
    energyRereads: 0, readRetries: 0, retryableThrottles: 0,
    requests: {} as Record<string, { count: number; ms: number }>,
  };
  let started = Date.now();
  let phase: "prepareMs" | "plugsMs" | "snapshotMs" = "prepareMs";
  const mark = (next?: typeof phase) => {
    const now = Date.now();
    totals[phase] += now - started;
    started = now;
    if (next) phase = next;
  };
  return { totals, mark };
}

function streamError(err: unknown): Extract<ApplyStreamEvent, { type: "error" }> {
  if (err instanceof BungieHttpError && err.status === 401) {
    return {
      type: "error",
      error: "Bungie needs new permissions — sign in again to allow equipping",
      reauth: true,
    };
  }
  return {
    type: "error",
    error: err instanceof Error ? err.message : "Bungie request failed",
  };
}

/**
 * Apply a saved loadout: stage + equip the armor, weapons, and subclass, then bring each
 * target item's sockets to their target — mods / tuning / artifice / fragments / artifact
 * perks — planned from the items' live sockets, each insert checked once it's in.
 * Plugs for an item whose equip failed are skipped (and say so, with that item's
 * message) rather than attempted.
 *
 * Success is an NDJSON stream of `ApplyStreamEvent` so the client can watch each
 * transfer / equip / plug as it happens. Auth and validation failures stay JSON.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  const refused = rejectCrossSite(request);
  if (refused) return refused;
  const user = await readUser();
  const token = await getValidAccessToken();
  if (!user?.destinyMembershipId || user.destinyMembershipType == null || !token) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    raw = null;
  }
  const body = parseBody(raw);
  if (!body) {
    const stale = !!raw && typeof raw === "object" && (("plugs" in raw && !("targets" in raw)) || "reserved" in raw);
    return NextResponse.json({ error: stale ? STALE_PAGE_MESSAGE : "Invalid request" }, { status: 400 });
  }

  const timing = applyTiming();
  const { totals } = timing;
  const http = createBungieHttp(token, ({ kind, ms, retry, code }) => {
    const calls = totals.requests[kind] ??= { count: 0, ms: 0 };
    calls.count++;
    calls.ms += ms;
    if (retry) totals.readRetries++;
    if (code !== undefined && THROTTLE_CODES.has(code)) totals.retryableThrottles++;
  });
  const membershipType = user.destinyMembershipType;
  const membershipId = user.destinyMembershipId;
  const { characterId, items, targets, spares, applyId, snapshot, known } = body;
  const policy = policyFor(body.policy, !!snapshot);
  let applyKind: "set" | "save" | "equip" | "outfit" = "outfit";
  if (body.policy) applyKind = "set";
  else if (snapshot) applyKind = "save";
  else if (items.length) applyKind = "equip";
  const confirmedWorn = new Set(body.policy?.worn);
  const reads = { ...targets, items: targets.items.filter(t => {
    const item = known?.[t.itemInstanceId];
    return !item || !confirmedWorn.has(t.itemInstanceId) || (t.kind === "armor" && !item.energy);
  }) };
  const encoder = new TextEncoder();

  // The cancel flag lives in the database (another instance takes the cancel request),
  // read through Vercel's shared cache at most once a second. `shouldStop` polls in the
  // background for transfers/plugs; `confirm` awaits the read before EquipItems & SnapshotLoadout.
  const cancel = watchApplyCancel(
    applyId ? () => isApplyCancelled(user.membershipId, applyId) : undefined,
  );

  // For the one summary line each apply logs (see logApply).
  let outcome: ApplyOutcomeKind = "error";
  let equipCounts: Parameters<typeof logApply>[0]["equip"] = { ok: 0, failed: 0 };
  let errorCode: number | undefined;
  let plan: LivePlan | undefined;
  /** Filled as each insert settles, so a cancelled or failed apply still logs what ran. */
  const outcomes: PlugOutcome[] = [];

  // Single applies can finish after disconnect. A set must stop at the next
  // checkpoint because the client can no longer account for its writes.
  let closed = false;
  const disconnected = () => policy.cancelOnDisconnect && closed;
  const shouldStop = async () => disconnected() || cancel.shouldStop();
  const confirmStop = async () => disconnected() || await cancel.confirm() || disconnected();
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      closed = true;
    },
    async start(controller) {
      const send = (event: ApplyStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };
      try {
        // Live socket reads don't depend on equips: overlap them with transfers/equips
        // (keeping protected-plug reads separate so EquipItems never waits on settings),
        // and re-read any target id missing after staging before planning plugs.
        const { livePromise, protectedPromise } = startApplyLiveData({
          http,
          membershipType,
          membershipId,
          characterId,
          targets: reads,
        });

        // A set equips its worn subclass and artifact again, whatever the reads say.
        const canSkip = (id: string) => !policy.reequipWorn || items.some(i => i.itemInstanceId === id && i.slot);
        const equip =
          items.length > 0
            ? await stageAndEquip({
                http,
                membershipType,
                membershipId,
                characterId,
                items,
                spares,
                policy,
                alreadyWorn: {
                  ids: new Set([...confirmedWorn, ...reads.items.map(t => t.itemInstanceId).filter(canSkip)]),
                  read: async () => {
                    const worn = new Set(confirmedWorn);
                    // After a transition the run's equip receipts supersede lagging reads.
                    if (policy.preferReceipts && worn.size) return worn;
                    const live = await livePromise;
                    for (const [id, item] of live) {
                      if (item.worn && canSkip(id)) worn.add(id);
                    }
                    return worn;
                  },
                },
                shouldStop,
                confirmStop,
                onProgress: send,
              })
            : [];

        const equipOk = equip.filter((r) => r.ok).length;
        const codes: Record<number, number> = {};
        for (const { code } of equip) if (code !== undefined) codes[code] = (codes[code] ?? 0) + 1;
        equipCounts = { ok: equipOk, failed: equip.length - equipOk, codes };
        if (policy.allOrNothing && equipCounts.failed) {
          send({ type: "plugs-planned", plugs: [], inPlace: [] });
          send({ type: "done", equip, plugs: [], items: {} });
          outcome = "done";
          return;
        }
        const [initialLive, protectedPlugs] = await Promise.all([livePromise, protectedPromise]);
        const live = await rereadMissingLiveItems({
          http,
          membershipType,
          membershipId,
          characterId,
          targets: reads,
          live: initialLive,
        });
        timing.mark("plugsMs");
        const out = await applyPlugTargets({
          http,
          membershipType,
          membershipId,
          characterId,
          targets,
          equip,
          policy,
          liveData: { live, protectedPlugs, known },
          shouldStop,
          deadline: startedAt + PLUG_DEADLINE_MS,
          onPlanned: (p) => {
            plan = p;
            send({ type: "plugs-planned", plugs: p.plugs, inPlace: p.inPlace, kept: p.kept });
          },
          onReplanned: ({ plugs, ...change }) => {
            if (plan) plan = { ...plan, plugs };
            send({ type: "plugs-replanned", ...change });
          },
          onEnergyReread: () => totals.energyRereads++,
          onOutcome: (o) => outcomes.push(o),
          onProgress: (event) => {
            if (event.phase === "start") send({ type: "plug-start", plug: event.plug });
            else send({ type: "plug", result: event.result });
          },
        });

        outcomes.splice(0, outcomes.length, ...out.outcomes); // A repair can replace an earlier outcome.
        const plugsOut = out.outcomes.map((o) => o.result);
        const snapshotOutcome = out.verificationError ? undefined : await snapshotAfterApply({
          http,
          membershipType,
          snapshot,
          equip,
          plugs: plugsOut,
          isClosed: () => closed,
          confirmStop,
          remainingMs: () => startedAt + STREAM_DEADLINE_MS - Date.now(),
          onStart: snapshot
            ? () => {
                timing.mark("snapshotMs");
                send({ type: "snapshot-start", loadoutIndex: snapshot.loadoutIndex });
              }
            : undefined,
        });

        if (snapshotOutcome && !snapshotOutcome.ok) errorCode = snapshotOutcome.code;
        send({
          type: "done",
          equip,
          plugs: plugsOut,
          items: out.items,
          verificationError: out.verificationError,
          ...(snapshotOutcome ? { snapshot: snapshotOutcome } : {}),
        });
        outcome = "done";
      } catch (err) {
        if (err instanceof ApplyCancelledError) {
          outcome = "cancelled";
          send({ type: "cancelled" });
          return;
        }
        if (err instanceof BungieHttpError) errorCode = err.code;
        // Cookies can't change once the stream has started, so unlike the equip route
        // the dead session isn't cleared here: the client signs out on `reauth`.
        send(streamError(err));
      } finally {
        timing.mark();
        logApply({
          outcome,
          kind: applyKind,
          timing: totals,
          ms: Date.now() - startedAt,
          equip: equipCounts,
          code: errorCode,
          plugs: plan && summarize(targets.items.length, plan, outcomes),
        });
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Already closed by a failed enqueue.
          }
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
