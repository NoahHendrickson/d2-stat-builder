import { NextResponse } from "next/server";
import { snapshotLoadout } from "bungie-api-ts/destiny2";
import { createBungieHttp, BungieHttpError } from "@/lib/bungie/http";
import { parseApplyTargets, parseEquipItems, parseSpares } from "@/lib/bungie/equip-route";
import { isBungieId } from "@/lib/bungie/ids";
import {
  LOADOUT_ACTION_GAP_MS,
  parseSnapshotRequest,
  type SnapshotRequest,
} from "@/lib/bungie/ingame-loadouts";
import {
  applyPlugTargets,
  readApplyLiveData,
  summarize,
  type PlugOutcome,
  type PlugSummary,
} from "@/lib/bungie/apply-plugs-server";
import type { ApplyTargets, LivePlan } from "@/lib/loadouts/apply-targets";
import type { EquipItemState, SpareItems } from "@/lib/bungie/equip-plan";
import {
  ApplyCancelledError,
  stageAndEquip,
  type ApplyStreamEvent,
  type SnapshotOutcome,
} from "@/lib/bungie/equip-server";
import { getValidAccessToken, readUser } from "@/lib/bungie/session";
import { withThrottleRetry } from "@/lib/bungie/throttle";
import { rejectCrossSite } from "@/lib/http/same-origin";
import { isApplyCancelled, isApplyId } from "@/lib/loadouts/apply-cancel-store";
import { sleep } from "@/lib/sleep";

/**
 * A full apply is long: up to 11 items × (2 vault hops + up to 3 spares vaulted, each
 * followed by a retry) transfers at 150 ms spacing, plus a character-inventory read
 * when the live fallback runs, then one batch of parallel item reads (each target item's
 * live sockets), then every plug one at a time. Bungie often takes ~2 s
 * to answer each plug insert, so a big loadout (armor mods, subclass, artifact) runs
 * well past a minute. At 60 s Vercel killed the stream mid-way and the last mods were
 * never sent (10 of 49 production applies on 2026-10-31/11-01). 300 s is within the
 * Pro plan's Fluid limit, and the time is spent waiting on Bungie, so it costs little.
 */
export const maxDuration = 300;
/**
 * No plug insert starts later than this into the request. One insert can still take
 * ~16 s (three ~2 s attempts with two 5 s throttle waits), so this leaves room for it to
 * finish and for `done` to report the rest as not attempted, instead of the stream being
 * killed with no word on which plugs never went out.
 */
const PLUG_DEADLINE_MS = (maxDuration - 30) * 1000;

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
   * sockets after equipping and works out the inserts itself (see apply-targets.ts).
   */
  targets: ApplyTargets;
  /** Same-slot pieces the server may vault when a character's slot is full. */
  spares: SpareItems;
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
  if (items.length === 0 && targets.items.length === 0 && !b.snapshot) return null;
  if (b.applyId !== undefined && !isApplyId(b.applyId)) return null;
  let snapshot: SnapshotRequest | undefined;
  if (b.snapshot !== undefined) {
    const parsed = parseSnapshotRequest(b.snapshot);
    if (!parsed || parsed.characterId !== b.characterId) return null;
    snapshot = parsed;
  }
  return { characterId: b.characterId, items, targets, spares, applyId: b.applyId, snapshot };
}

type ApplyOutcomeKind = "done" | "cancelled" | "error";

/**
 * One line per apply, for reading apply health in the logs: counts, error codes and plug
 * hashes only — nothing that names the player.
 */
function logApply(line: {
  outcome: ApplyOutcomeKind;
  ms: number;
  equip: { ok: number; failed: number };
  plugs?: PlugSummary;
}) {
  console.info(`[apply-loadout] ${JSON.stringify(line)}`);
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
    const stale = !!raw && typeof raw === "object" && "plugs" in raw && !("targets" in raw);
    return NextResponse.json({ error: stale ? STALE_PAGE_MESSAGE : "Invalid request" }, { status: 400 });
  }

  const http = createBungieHttp(token);
  const membershipType = user.destinyMembershipType;
  const membershipId = user.destinyMembershipId;
  const { characterId, items, targets, spares, applyId, snapshot } = body;
  const encoder = new TextEncoder();

  // The cancel flag lives in the database (another instance takes the cancel request),
  // read through Vercel's shared cache at most once a second. Polling runs in the
  // background so Bungie calls never block on cache/DB RTT, while a cancel still lands
  // within a step or two.
  const cancelOwner = user.membershipId;
  let cancelled = false;
  let lastCancelCheck = 0;
  let cancelPoll: Promise<void> | undefined;
  const pollCancel = () => {
    if (cancelled || cancelPoll || !applyId) return;
    lastCancelCheck = Date.now();
    cancelPoll = isApplyCancelled(cancelOwner, applyId)
      .then((hit) => {
        if (hit) cancelled = true;
      })
      .catch(() => {})
      .finally(() => {
        cancelPoll = undefined;
      });
  };
  const shouldStop = applyId
    ? async () => {
        if (cancelled) return true;
        if (Date.now() - lastCancelCheck >= 1000) pollCancel();
        return cancelled;
      }
    : undefined;
  pollCancel();

  // For the one summary line each apply logs (see logApply).
  let outcome: ApplyOutcomeKind = "error";
  let equipCounts = { ok: 0, failed: 0 };
  let plan: LivePlan | undefined;
  /** Filled as each insert settles, so a cancelled or failed apply still logs what ran. */
  const outcomes: PlugOutcome[] = [];

  // Once the client goes away (tab closed, connection dropped) the controller rejects
  // every enqueue; keep applying — Bungie is mid-way through the character — but stop
  // writing so the stream doesn't throw its way out of the handler.
  let closed = false;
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
        // Live socket reads don't depend on equips: overlap them with transfers/equips,
        // and let stageAndEquip skip EquipItems for items Bungie already shows as worn.
        const liveRead =
          targets.items.length > 0
            ? readApplyLiveData({ http, membershipType, membershipId, characterId, targets })
            : undefined;
        // Avoid an unhandled rejection if stageAndEquip throws (e.g. cancelled) before liveRead is awaited.
        liveRead?.catch(() => {});

        const equip =
          items.length > 0
            ? await stageAndEquip({
                http,
                membershipType,
                membershipId,
                characterId,
                items,
                spares,
                alreadyWorn: liveRead
                  ? async () => {
                      const { live } = await liveRead;
                      const worn = new Set<string>();
                      for (const [id, item] of live) if (item.worn) worn.add(id);
                      return worn;
                    }
                  : undefined,
                shouldStop,
                onProgress: (event) => {
                  if (event.phase === "start") {
                    send({ type: "item-start", itemInstanceId: event.itemInstanceId });
                  } else {
                    send({ type: "item", result: event.result });
                  }
                },
              })
            : [];

        const equipOk = equip.filter((r) => r.ok).length;
        equipCounts = { ok: equipOk, failed: equip.length - equipOk };
        const liveData = liveRead ? await liveRead : undefined;
        const out = await applyPlugTargets({
          http,
          membershipType,
          membershipId,
          characterId,
          targets,
          equip,
          liveData,
          shouldStop,
          deadline: startedAt + PLUG_DEADLINE_MS,
          onPlanned: (p) => {
            plan = p;
            send({ type: "plugs-planned", plugs: p.plugs, inPlace: p.inPlace, kept: p.kept });
          },
          onOutcome: (o) => outcomes.push(o),
          onProgress: (event) => {
            if (event.phase === "start") send({ type: "plug-start", plug: event.plug });
            else send({ type: "plug", result: event.result });
          },
        });

        const plugsOut = out.outcomes.map((o) => o.result);
        let snapshotOutcome: SnapshotOutcome | undefined;
        if (snapshot && equip.every((r) => r.ok) && plugsOut.every((r) => r.ok)) {
          await sleep(LOADOUT_ACTION_GAP_MS);
          if (applyId) {
            if (cancelPoll) await cancelPoll;
            if (!cancelled && (await isApplyCancelled(cancelOwner, applyId).catch(() => false))) {
              cancelled = true;
            }
            if (cancelled) throw new ApplyCancelledError();
          }
          try {
            await withThrottleRetry(() =>
              snapshotLoadout(http, { ...snapshot, membershipType }),
            );
            snapshotOutcome = { ok: true };
          } catch (err) {
            if (err instanceof BungieHttpError && err.status === 401) {
              snapshotOutcome = { ok: false, error: "Bungie needs you to sign in again", reauth: true };
            } else {
              snapshotOutcome = {
                ok: false,
                error: err instanceof Error ? err.message : "Bungie request failed",
              };
            }
          }
        }

        send({
          type: "done",
          equip,
          plugs: plugsOut,
          items: out.items,
          ...(snapshotOutcome ? { snapshot: snapshotOutcome } : {}),
        });
        outcome = "done";
      } catch (err) {
        if (err instanceof ApplyCancelledError) {
          outcome = "cancelled";
          send({ type: "cancelled" });
          return;
        }
        // Cookies can't change once the stream has started, so unlike the equip route
        // the dead session isn't cleared here: the client signs out on `reauth`.
        send(streamError(err));
      } finally {
        logApply({
          outcome,
          ms: Date.now() - startedAt,
          equip: equipCounts,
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
