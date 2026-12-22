// Server half of the inventory manager's moves (POST /api/bungie/move): runs a planned
// move against Bungie one call at a time, backing off when Bungie throttles us.
import type { HttpClient } from "bungie-api-ts/http";
import {
  equipItem,
  pullFromPostmaster,
  transferItem,
  type BungieMembershipType,
} from "bungie-api-ts/destiny2";
import { BungieHttpError } from "./http";
import type { WriteFailure } from "./refusals";
import { ACTION_SPACING_MS, equipFailure, transferFailure } from "./equip-server";
import { THROTTLED_MESSAGE, createPacer, isThrottled } from "./throttle";
import { landingAfter, planMove, type Landing, type MoveRequest, type MoveStep } from "./move-plan";

export type MoveResult =
  | { ok: true; landed: Landing }
  | {
      ok: false;
      error: string;
      /** Where the item was left when a later step failed; null when it never moved. */
      landed: Landing | null;
      /** The next move would be refused too: in an activity, throttled, or Bungie is down. */
      blocked?: true;
      /** Bungie's answer was lost, so the move may have gone through. */
      unknown?: true;
    };

function stepFailure(step: MoveStep, err: unknown): Pick<WriteFailure, "message" | "blocked" | "unknown"> {
  const { message, blocked, unknown } = step.kind === "equip" ? equipFailure(err) : transferFailure(err, step.kind === "toVault");
  return { message: isThrottled(err) ? THROTTLED_MESSAGE : message, blocked, unknown };
}

/**
 * Run one move. Bungie 401s are re-thrown (the route clears the session); every other
 * failure becomes `{ ok: false }` with where the item ended up, so the client can show
 * it there instead of snapping it back.
 */
export async function runMove({
  http,
  membershipType,
  request,
}: {
  http: HttpClient;
  membershipType: BungieMembershipType;
  request: MoveRequest;
}): Promise<MoveResult> {
  let steps: MoveStep[];
  try {
    steps = planMove(request);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Can't move that", landed: null };
  }

  const { itemId, itemHash, stackSize } = request;
  const call = (step: MoveStep) => {
    const base = { itemId, characterId: step.characterId, membershipType };
    switch (step.kind) {
      case "pull":
        return pullFromPostmaster(http, { ...base, itemReferenceHash: itemHash, stackSize });
      case "toVault":
      case "fromVault":
        return transferItem(http, {
          ...base,
          itemReferenceHash: itemHash,
          stackSize,
          transferToVault: step.kind === "toVault",
        });
      case "equip":
        return equipItem(http, base);
    }
  };

  let landed: Landing | null = null;
  const pacer = createPacer(ACTION_SPACING_MS);
  for (const step of steps) {
    try {
      await pacer.run(() => call(step));
    } catch (err) {
      if (err instanceof BungieHttpError && err.status === 401) throw err;
      const { message, blocked, unknown } = stepFailure(step, err);
      return { ok: false, error: message, landed, blocked, unknown };
    }
    landed = landingAfter(step);
  }

  // A no-op plan (already there) lands where it started.
  if (!landed) {
    landed =
      request.to.kind === "vault"
        ? { kind: "vault" }
        : { kind: "character", characterId: request.to.characterId, equipped: request.to.equip };
  }
  return { ok: true, landed };
}
