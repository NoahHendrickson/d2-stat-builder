"use client";

import { useEffect } from "react";
import { queryOptions, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { handleSessionExpired } from "@/lib/auth/sign-out";
import type { InGameLoadoutsResponse } from "@/lib/bungie/ingame-loadouts";
import {
  fetchInGameLoadouts,
  inGameLoadoutsKey,
  InGameLoadoutsError,
  isReadNewerThanWrite,
  rememberRead,
  SLOT_REREAD_TRIES,
  SLOT_REREAD_DELAY_MS,
} from "./ingame-save";

class StaleSlotsError extends Error {}

/**
 * A character's in-game loadout slots, for the dialogs that show them. Always refetched
 * and never kept once closed: the slots are whatever the game holds right now, and a
 * pick there decides what gets overwritten or deleted. A load that finds the session
 * gone signs out. Drops a pre-write Bungie read so optimistic slot updates don't revert
 * mid-run.
 */
export function useInGameLoadouts(characterId: string | undefined, enabled: boolean) {
  const queryClient = useQueryClient();
  const query = useQuery({ ...slotQuery(queryClient, characterId), enabled: enabled && !!characterId });
  const reauth = query.error instanceof InGameLoadoutsError && query.error.reauth;
  useEffect(() => {
    if (reauth) void handleSessionExpired(queryClient);
  }, [reauth, queryClient]);
  return query;
}

export function slotQuery(queryClient: QueryClient, characterId: string | undefined) {
  return queryOptions({
    queryKey: inGameLoadoutsKey(characterId),
    queryFn: async () => {
      const fresh = await fetchInGameLoadouts(characterId!);
      const cached = queryClient.getQueryData<InGameLoadoutsResponse>(inGameLoadoutsKey(characterId));
      if (!isReadNewerThanWrite(characterId!, fresh) || (cached?.mintedAt ?? -Infinity) > (fresh.mintedAt ?? -Infinity)) {
        if (cached) return cached;
        throw new StaleSlotsError("Waiting for Bungie to update your slots");
      }
      rememberRead(characterId!, fresh);
      return fresh;
    },
    staleTime: 0,
    gcTime: 0,
    retry: (count, error) => error instanceof StaleSlotsError && count < SLOT_REREAD_TRIES - 1,
    retryDelay: SLOT_REREAD_DELAY_MS,
  });
}
