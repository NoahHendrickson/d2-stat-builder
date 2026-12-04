"use client";

import {
  skipToken,
  useQuery,
  useQueryClient,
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

/** Shared query options for the immutable session manifest (no progress/updating subscriptions). */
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
 * Data-only subscriber for the loaded Destiny manifest. Unlike `useManifest()`, this does
 * not subscribe to download progress or background-revalidation flags, so consumers don't
 * re-render on every progress tick during cold loads.
 */
export function useManifestData(): Manifest | undefined {
  return useManifestQuery().data;
}

/**
 * Loads the Destiny manifest once per page session via the shared query cache,
 * so every subscriber sees the same status and download progress. Gated on an
 * authenticated session: signed-out visitors never fetch game data.
 */
export function useManifest(): ManifestStatus {
  // Subscribe-only view of download progress; written from the query function.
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

  const manifest = useManifestQuery();

  if (manifest.data) {
    return { state: "ready", manifest: manifest.data, updating: updating.data ?? false };
  }
  if (manifest.isError) {
    const err = manifest.error;
    return {
      state: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (manifest.isFetching) {
    return {
      state: "loading",
      message: progress.data?.message ?? "Loading manifest…",
      progress: progress.data?.progress ?? 0,
    };
  }
  return { state: "idle" };
}
