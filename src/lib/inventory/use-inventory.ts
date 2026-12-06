"use client";

import { useEffect, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { DestinyProfileResponse } from "bungie-api-ts/destiny2";
import { profileKey } from "@/lib/armory/keys";
import { sessionMembershipId, useProfile } from "@/lib/armory/use-profile";
import type { SessionState } from "@/lib/auth/use-session";
import type { Manifest } from "@/lib/manifest/load";
import { MANIFEST_KEY, manifestStatusOf, useManifestQuery } from "@/lib/manifest/use-manifest";
import { useStoreValue } from "@/lib/value-store";
import { deriveInventory, type ManagerInventory } from "./build";
import { applyLocks, lockOps, settledLocks } from "./lock-queue";
import { moveOps } from "./move-queue";
import { applyMoves, settledOps } from "./moves";

/**
 * How often the manager refetches the profile while it's on screen: items picked up or
 * moved in game show up within this long (DIM refreshes as often).
 */
const REFRESH_MS = 30_000;

/** Forget the finished moves `base`, a new profile, already shows. */
function dropSettledMoves(base: ManagerInventory, now: number) {
  const settled = settledOps(base, moveOps.get(), now);
  if (settled.size > 0) moveOps.set(moveOps.get().filter((o) => !settled.has(o.id)));
}

/**
 * The account as useInventory lays it out, read once at click time by pages that don't
 * show it. Undefined until the profile and manifest are in.
 */
export function peekInventory(
  queryClient: QueryClient,
): { inventory: ManagerInventory; membershipId: string } | undefined {
  const membershipId = sessionMembershipId(queryClient.getQueryData<SessionState>(["session"]));
  const manifest = queryClient.getQueryData<Manifest>(MANIFEST_KEY);
  const profile = queryClient.getQueryData<DestinyProfileResponse>(profileKey(membershipId));
  if (!membershipId || !manifest || !profile) return undefined;
  const base = deriveInventory(profile, manifest);
  dropSettledMoves(base, Date.now());
  return { inventory: applyMoves(base, moveOps.get()), membershipId };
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
  const data = useMemo(
    () => (base ? applyLocks(applyMoves(base, ops), locks) : undefined),
    [base, ops, locks],
  );
  return { data, profile, manifestStatus, membershipId };
}
