"use client";

import { useEffect } from "react";
import { useSession } from "@/lib/auth/use-session";
import { getOptimizerStore } from "./optimizer-store";

/**
 * Spawn the solver worker as soon as the player is signed in so it finishes booting in
 * parallel with manifest hydration and armory normalization, rather than after ready.
 */
export function useOptimizerWarmup(): void {
  const session = useSession();
  const enabled = Boolean(session.data?.authenticated);
  useEffect(() => {
    if (enabled) getOptimizerStore().warm();
  }, [enabled]);
}
