"use client";

import { useEffect, useMemo, useState } from "react";
import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import { profileKey } from "@/lib/armory/keys";
import { sessionMembershipId, useProfile } from "@/lib/armory/use-profile";
import type { SessionState } from "@/lib/auth/use-session";
import type { Manifest } from "@/lib/manifest/load";
import { MANIFEST_KEY, manifestStatusOf, useManifestQuery } from "@/lib/manifest/use-manifest";
import { useStoreValue } from "@/lib/value-store";
import { deriveInventory, type ManagerInventory } from "./build";
import { applyLocks, lockOps, sameLockTargets, settledLocks, type LockOp } from "./lock-queue";
import { moveOps } from "./move-queue";
import { applyMoves, sameMoveTargets, settledOps, type MoveOp } from "./moves";

/**
 * How often the manager refetches the profile while it's on screen: items picked up or
 * moved in game show up within this long (DIM refreshes as often).
 */
const REFRESH_MS = 30_000;

/** The account as the last profile has it. Undefined until the profile and manifest are in. */
function peekBase(queryClient: QueryClient): { base: ManagerInventory; membershipId: string } | undefined {
  const membershipId = sessionMembershipId(queryClient.getQueryData<SessionState>(["session"]));
  const manifest = queryClient.getQueryData<Manifest>(MANIFEST_KEY);
  const profile = queryClient.getQueryData<DestinyProfileResponse>(profileKey(membershipId));
  if (!membershipId || !manifest || !profile) return undefined;
  return { base: deriveInventory(profile, manifest), membershipId };
}

function dropSettledMoves(base: ManagerInventory, now: number) {
  const settled = settledOps(base, moveOps.get(), now);
  if (settled.size > 0) moveOps.set(moveOps.get().filter((o) => !settled.has(o.id)));
}

/**
 * Forget the finished moves the last profile already shows. useInventory does this on each
 * new profile; a page that doesn't use it calls this before peekInventory.
 */
export function settleMoves(queryClient: QueryClient): void {
  const account = peekBase(queryClient);
  if (account) dropSettledMoves(account.base, Date.now());
}

/**
 * The account with the moves in flight laid over it, read once at click time by pages that
 * don't use useInventory. Lock changes in flight aren't included. Undefined until the
 * profile and manifest are in.
 */
export function peekInventory(
  queryClient: QueryClient,
): { inventory: ManagerInventory; membershipId: string } | undefined {
  const account = peekBase(queryClient);
  return account && { inventory: applyMoves(account.base, moveOps.get()), membershipId: account.membershipId };
}

/**
 * Keep a single snapshot per mounted page. Compare only the small inventory projection
 * on a new profile, so unchanged rows and tiles keep their props. The raw base still
 * drives settlement on every refresh, even if the inventory looks identical.
 */
export function createInventoryView() {
  let previous: {
    raw: ManagerInventory;
    base: ManagerInventory;
    moves: readonly MoveOp[];
    locks: readonly LockOp[];
    data: ManagerInventory;
  } | undefined;

  return (raw: ManagerInventory | undefined, moves: readonly MoveOp[], locks: readonly LockOp[]) => {
    if (!raw) {
      previous = undefined;
      return undefined;
    }
    const prev = previous;
    const base = raw === prev?.raw ? prev.base : replaceEqualDeep(prev?.base, raw);
    // Acknowledging a move or lock only changes its status and timestamp. A move
    // that landed somewhere else, a rollback, or a new request must still apply.
    if (
      prev &&
      base === prev.base &&
      sameMoveTargets(moves, prev.moves) &&
      sameLockTargets(locks, prev.locks)
    ) {
      previous = { ...prev, raw, moves, locks };
      return prev.data;
    }
    const data = applyLocks(applyMoves(base, moves), locks);
    previous = { raw, base, moves, locks, data };
    return data;
  };
}

/**
 * The whole account laid out for the manager: characters, vault, postmaster, and
 * account-wide inventories, with the moves and lock changes still in flight (or not yet
 * reflected by Bungie's profile) applied on top. Derived from the same profile query
 * the armory uses, so a refetch anywhere refreshes this too.
 */
export function useInventory() {
  const { query: profile, membershipId } = useProfile({ refreshMs: REFRESH_MS });
  // Data and error only: a status without progress, so download ticks don't re-render this.
  const manifestQuery = useManifestQuery();
  const manifest = manifestQuery.data;
  const manifestStatus = manifestStatusOf(manifestQuery);
  const base = useMemo<ManagerInventory | undefined>(
    () => (profile.data && manifest ? deriveInventory(profile.data, manifest) : undefined),
    [profile.data, manifest],
  );

  // A new profile: forget the finished moves and locks it already shows.
  useEffect(() => {
    if (!base) return;
    const now = Date.now();
    dropSettledMoves(base, now);
    const locks = settledLocks(base, lockOps.get(), now);
    if (locks.size > 0) lockOps.set(lockOps.get().filter((o) => !locks.has(o.id)));
  }, [base]);

  const ops = useStoreValue(moveOps);
  const locks = useStoreValue(lockOps);
  const [selectInventory] = useState(createInventoryView);
  const data = useMemo(() => selectInventory(base, ops, locks), [selectInventory, base, ops, locks]);
  return { data, profile, manifestStatus, membershipId };
}
