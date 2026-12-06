"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchProfileItemCounts } from "@/lib/armory/fetch-profile-counts";
import { useSession } from "@/lib/auth/use-session";
import { useManifest } from "@/lib/manifest/use-manifest";

const DIAGNOSTICS_COUNTS_KEY = ["armory-diagnostics-counts"];

function manifestLine(status: ReturnType<typeof useManifest>): string {
  if (status.state === "ready") {
    return `ready (${status.manifest.version})${status.updating ? ", newer version downloading" : ""}`;
  }
  if (status.state === "loading") return "loading…";
  if (status.state === "error") return `error: ${status.message}`;
  return "idle";
}

export interface ArmoryDiagnosticsProps {
  characterCount: number;
  normalizedArmor: number;
  armoryReady: boolean;
  loadError?: string;
}

/** Support-safe armory diagnostics: counts only, no membership IDs or item details. */
export function ArmoryDiagnostics({
  characterCount,
  normalizedArmor,
  armoryReady,
  loadError,
}: ArmoryDiagnosticsProps) {
  const session = useSession();
  const manifestStatus = useManifest();

  const rawItemsQuery = useQuery({
    queryKey: DIAGNOSTICS_COUNTS_KEY,
    queryFn: fetchProfileItemCounts,
    enabled: armoryReady && loadError === undefined,
    staleTime: 0,
  });

  const linkedDestinyProfile = Boolean(
    session.data?.user?.destinyMembershipId &&
      session.data.user.destinyMembershipType != null,
  );
  const rawItems = rawItemsQuery.data;

  return (
    <div className="space-y-1 rounded-md border border-foreground/10 bg-lifted px-3 py-2 text-xs">
      <p className="text-muted-foreground font-medium">Diagnostics</p>
      <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt>Linked Destiny profile</dt>
        <dd className="text-foreground tabular-nums">
          {linkedDestinyProfile ? "yes" : "no"}
        </dd>
        <dt>Characters from Bungie</dt>
        <dd className="text-foreground tabular-nums">{characterCount}</dd>
        {rawItems && (
          <>
            <dt>Raw items (equip / inv / vault)</dt>
            <dd className="text-foreground tabular-nums">
              {rawItems.equipped} / {rawItems.inventory} / {rawItems.vault}
            </dd>
          </>
        )}
        <dt>Normalized armor</dt>
        <dd className="text-foreground tabular-nums">{normalizedArmor}</dd>
        <dt>Manifest</dt>
        <dd className="text-foreground">{manifestLine(manifestStatus)}</dd>
        {loadError && (
          <>
            <dt>Load error</dt>
            <dd className="text-destructive">{loadError}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
