"use client";

import {
  skipToken,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useSession } from "@/lib/auth/use-session";
import { loadManifest, type Manifest } from "./load";

export type ManifestStatus =
  | { state: "idle" }
  | { state: "loading"; message: string; progress: number }
  | {
      state: "ready";
      manifest: Manifest;
      /** A newer manifest is downloading in the background (gear released with it can't be resolved yet). */
      updating: boolean;
    }
  | { state: "error"; message: string };

interface ManifestProgress {
  message: string;
  progress: number;
}

export const MANIFEST_KEY = ["manifest"];
const PROGRESS_KEY = ["manifest-progress"];
const UPDATING_KEY = ["manifest-updating"];

/**
 * The session's manifest query: the one hook for reading game data. It doesn't subscribe
 * to download progress or the background-update flag, so readers of `.data` don't
 * re-render on every progress tick during a cold load (`useManifest` adds those).
 * Gated on an authenticated session: signed-out visitors never fetch game data.
 */
export function useManifestQuery() {
  const session = useSession();
  const enabled = Boolean(session.data?.authenticated);
  const queryClient = useQueryClient();

  return useQuery<Manifest>({
    queryKey: MANIFEST_KEY,
    enabled,
    // The manifest is version-stamped and immutable for the page session:
    // never refetch, never garbage-collect, never deep-diff multi-MB tables.
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    structuralSharing: false,
    queryFn: () =>
      loadManifest({
        onProgress: (message, fraction) => {
          queryClient.setQueryData<ManifestProgress>(PROGRESS_KEY, {
            message,
            progress: fraction,
          });
        },
        // A newer version landed in the background: swap it in. Everything derived
        // from the manifest (armory normalization, mod/fragment scans) is keyed on
        // the manifest instance or version and recomputes from here.
        onUpdate: (manifest) => {
          queryClient.setQueryData<Manifest>(MANIFEST_KEY, manifest);
        },
        onUpdating: (value) => {
          queryClient.setQueryData<boolean>(UPDATING_KEY, value);
        },
      }),
  });
}

/**
 * The status a manifest query is in, for screens that say what game data is doing. Pure, so
 * every reader words it the same way; `extras` carries the progress and background-update
 * flag for the ones that subscribe to them (`useManifest`).
 */
export function manifestStatusOf(
  query: Pick<UseQueryResult<Manifest>, "data" | "isError" | "error" | "isFetching">,
  extras: { progress?: ManifestProgress; updating?: boolean } = {},
): ManifestStatus {
  if (query.data) {
    return { state: "ready", manifest: query.data, updating: extras.updating ?? false };
  }
  if (query.isError) {
    const err = query.error;
    return { state: "error", message: err instanceof Error ? err.message : String(err) };
  }
  if (query.isFetching) {
    return {
      state: "loading",
      message: extras.progress?.message ?? "Loading manifest…",
      progress: extras.progress?.progress ?? 0,
    };
  }
  return { state: "idle" };
}

/**
 * The manifest's status with its download progress and background-update flag: for the
 * loader and the game-data status, which show them. Everything else reads
 * `useManifestQuery().data`.
 */
export function useManifest(): ManifestStatus {
  // Subscribe-only views of download progress and the update flag; written from the query function.
  const progress = useQuery<ManifestProgress>({
    queryKey: PROGRESS_KEY,
    queryFn: skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const updating = useQuery<boolean>({
    queryKey: UPDATING_KEY,
    queryFn: skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return manifestStatusOf(useManifestQuery(), { progress: progress.data, updating: updating.data });
}
