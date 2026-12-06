"use client";

import { useQuery } from "@tanstack/react-query";
import { ArmoryDiagnostics } from "@/components/armory/armory-diagnostics";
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

export function ArmoryDiagnosticsPanel({
  characterCount,
  normalizedArmor,
  isLoading,
  isError,
  loadError,
}: {
  characterCount: number;
  normalizedArmor: number;
  isLoading: boolean;
  isError: boolean;
  loadError?: string;
}) {
  const session = useSession();
  const manifestStatus = useManifest();

  const rawItemsQuery = useQuery({
    queryKey: DIAGNOSTICS_COUNTS_KEY,
    queryFn: fetchProfileItemCounts,
    enabled: !isLoading && !isError,
    staleTime: 0,
  });

  const linkedDestinyProfile = Boolean(
    session.data?.user?.destinyMembershipId &&
      session.data.user.destinyMembershipType != null,
  );

  return (
    <ArmoryDiagnostics
      linkedDestinyProfile={linkedDestinyProfile}
      characterCount={characterCount}
      normalizedArmor={normalizedArmor}
      manifestLine={manifestLine(manifestStatus)}
      rawItems={rawItemsQuery.data}
      loadError={loadError}
    />
  );
}
