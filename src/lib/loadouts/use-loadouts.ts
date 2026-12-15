"use client";

import { useCallback } from "react";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createStore, useStore } from "@/lib/create-store";
import { useSession } from "@/lib/auth/use-session";
import { toast, type Notifier } from "@/lib/toast";
import {
  LOADOUT_SCHEMA_VERSION,
  editLoadoutTag,
  newerSavedLoadout,
  parseSavedLoadout,
  withLoadoutTag,
  type SavedLoadout,
  type SavedLoadoutData,
  type TagEditResult,
} from "./types";
import { isFashionOnly } from "./fashion";

export const LOADOUTS_QUERY_KEY = ["loadouts"] as const;
/** The same list with activity sets' private copies, which the server leaves out unless asked. */
const WITH_SET_COPIES_KEY = ["loadouts", "with-set-copies"] as const;

/** A failed /api/loadouts call, carrying the HTTP status (503 = storage not configured). */
export class LoadoutsApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LoadoutsApiError";
  }
  get notConfigured() {
    return this.status === 503;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as
    | ({ error?: string } & Record<string, unknown>)
    | null;
  if (!res.ok) {
    throw new LoadoutsApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

type Patch = (rows: SavedLoadout[]) => SavedLoadout[];
const noChanges: readonly Patch[] = [];
const pending = createStore(noChanges);

// Keep the server rows intact under pending changes. Removing one patch on failure
// reveals just that row, even after another write or a focus refetch has landed.
export function projectLoadouts(rows: SavedLoadout[], changes = pending.get()) {
  return changes.reduce((list, change) => change(list), rows);
}

async function optimistic<T>(patch: Patch, send: () => Promise<T>) {
  pending.set([...pending.get(), patch]);
  try {
    return await send();
  } finally {
    pending.set(pending.get().filter((p) => p !== patch));
  }
}

// Edits and tags to the same row must reach storage in order, even across remounts.
const writes = new Map<string, Promise<void>>();

function writeData(saved: SavedLoadout, loadout = saved.loadout): SavedLoadoutData {
  return {
    version: LOADOUT_SCHEMA_VERSION,
    loadout,
    ...(saved.optimizer ? { optimizer: saved.optimizer } : {}),
    ...(saved.builder ? { builder: saved.builder } : {}),
    ...(saved.modPlacement ? { modPlacement: saved.modPlacement } : {}),
    ...(saved.setOnly ? { setOnly: saved.setOnly } : {}),
  };
}

// One query holds every row; these split it, once, into gear loadouts and outfits (rows
// with only fashion, the Fashion tab's). Module-level so the selected lists keep their
// identity between renders.
const gearOnly = (rows: SavedLoadout[]) => rows.filter((l) => !isFashionOnly(l.loadout));
const outfitsOnly = (rows: SavedLoadout[]) => rows.filter((l) => isFashionOnly(l.loadout));

/** The signed-in player's saved loadouts (not outfits), newest-edited first. */
export function useLoadouts(previewChanges = false) {
  // The optimizer drops its saved link when a row disappears. Only the card
  // list should treat a pending deletion as final.
  return useLoadoutRows(LOADOUTS_QUERY_KEY, "/api/loadouts", true, gearOnly, previewChanges);
}

/** The signed-in player's outfits: loadouts with only fashion (the Fashion tab). */
export function useOutfits(previewChanges = false) {
  return useLoadoutRows(LOADOUTS_QUERY_KEY, "/api/loadouts", true, outfitsOnly, previewChanges);
}

/**
 * Every stored row, including the private copies activity sets keep (`setOnly`). Only
 * for what has to see those; anything showing the player's loadouts wants useLoadouts.
 */
export function useLoadoutsWithSetCopies(enabled = true) {
  // An in-game slot needs gear, so outfits are left out here too.
  return useLoadoutRows(WITH_SET_COPIES_KEY, "/api/loadouts?copies=1", enabled, gearOnly);
}

function useLoadoutRows(
  queryKey: readonly string[],
  path: string,
  enabled: boolean,
  select: (rows: SavedLoadout[]) => SavedLoadout[],
  previewChanges = false,
) {
  const session = useSession();
  const changes = useStore(pending, noChanges);
  const visible = useCallback(
    (rows: SavedLoadout[]) => select(projectLoadouts(rows, changes)),
    [select, changes],
  );
  return useQuery<SavedLoadout[], LoadoutsApiError, SavedLoadout[]>({
    queryKey,
    select: previewChanges ? visible : select,
    enabled: enabled && session.data?.authenticated === true,
    staleTime: 60_000,
    // A 503 (not configured) or 401 can't be fixed by retrying.
    retry: (count, err) => err.status >= 500 && err.status !== 503 && count < 2,
    queryFn: async () => {
      const { loadouts } = await api<{ loadouts: unknown[] }>(path);
      return loadouts
        .map(parseSavedLoadout)
        .filter((l): l is SavedLoadout => l !== null);
    },
  });
}

/** Reports a failed save on the action's spinner toast. */
export const reportLoadoutError = (pending: Notifier) => (err: { notConfigured: boolean; message: string }) =>
  pending.error(
    err.notConfigured ? "Loadout storage isn't configured — set DATABASE_URL" : err.message,
  );

/**
 * Run a loadout write under a spinner toast that turns into its outcome. The write is
 * awaited (rather than handed per-call `mutate` callbacks, which TanStack Query runs only
 * for the latest call on a mutation), so overlapping writes each settle their own toast.
 * `onSuccess` does the follow-up and returns the success toast's title, or title and
 * description. Resolves true when the write landed.
 */
export async function withLoadoutToast<T>(
  loading: string,
  run: () => Promise<T>,
  onSuccess: (result: T) => string | [title: string, description: string],
): Promise<boolean> {
  const pending = toast.loading(loading);
  let result: T;
  try {
    result = await run();
  } catch (err) {
    reportLoadoutError(pending)(err as { notConfigured: boolean; message: string });
    return false;
  }
  const [title, description] = [onSuccess(result)].flat();
  pending.success(title, description);
  return true;
}

/** Patch both lists. A GET started before this write mustn't put the old row back. */
function patchLists(client: QueryClient, patch: Patch) {
  for (const queryKey of [LOADOUTS_QUERY_KEY, WITH_SET_COPIES_KEY]) {
    const state = client.getQueryState(queryKey);
    if (!state) continue;
    const interrupted = state.fetchStatus === "fetching";
    const filter = { queryKey, exact: true };
    if (interrupted) void client.cancelQueries(filter);
    client.setQueryData<SavedLoadout[]>(queryKey, (list) => {
      if (!list) return;
      const next = patch(list);
      return queryKey === LOADOUTS_QUERY_KEY ? next.filter((l) => !l.setOnly) : next;
    });
    // Resume an interrupted sync so another device's changes aren't missed.
    // An inactive list can wait for its next mount.
    if (interrupted) void client.invalidateQueries(filter);
  }
}

type Edit = { id: string; data: SavedLoadoutData } | { id: string; tag: string; present: boolean };

function editedData(row: SavedLoadout, edit: Edit) {
  return "data" in edit ? edit.data : writeData(row, withLoadoutTag(row.loadout, edit.tag, edit.present));
}

export function saveEdit(client: QueryClient, edit: Edit) {
  const { id } = edit;
  const updatedAt = Date.now();
  const preview: Patch = (rows) => rows.map((row) => row.id !== id ? row : {
    ...editedData(row, edit), id, createdAt: row.createdAt, updatedAt,
  });
  return optimistic(preview, async () => {
    const send = async () => {
      // Rebase a tag on the last successful edit, never on a later pending one.
      const current = client.getQueryData<SavedLoadout[]>(LOADOUTS_QUERY_KEY)?.find((l) => l.id === id);
      const data = "data" in edit ? edit.data : current && editedData(current, edit);
      if (!data) throw new LoadoutsApiError(404, "Loadout no longer available");
      const { loadout } = await api<{ loadout: unknown }>(`/api/loadouts/${id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      });
      const saved = parseSavedLoadout(loadout);
      if (!saved) throw new LoadoutsApiError(500, "Server returned an unreadable loadout");
      patchLists(client, (list) => list.map((l) => l.id === id ? newerSavedLoadout(l, saved) : l));
      return saved;
    };
    const result = (writes.get(id) ?? Promise.resolve()).then(send);
    const done = result.then(() => {}, () => {});
    writes.set(id, done);
    try {
      return await result;
    } finally {
      if (writes.get(id) === done) writes.delete(id);
    }
  });
}

const without = (ids: readonly string[]): Patch => {
  const gone = new Set(ids);
  return (list) => list.filter((l) => !gone.has(l.id));
};

export function deleteLoadouts(client: QueryClient, target: string | readonly string[]) {
  const ids = typeof target === "string" ? [target] : target;
  return optimistic(without(ids), async () => {
    await Promise.all(ids.map((id) => writes.get(id)));
    let deleted: readonly string[];
    if (typeof target === "string") {
      await api(`/api/loadouts/${target}`, { method: "DELETE" });
      deleted = ids;
    } else {
      ({ deleted } = await api<{ deleted: string[] }>("/api/loadouts", {
        method: "DELETE",
        body: JSON.stringify({ ids }),
      }));
    }
    patchLists(client, without(deleted));
    return deleted;
  });
}

export function useLoadoutMutations() {
  const queryClient = useQueryClient();
  const patchList = (fn: Patch) => patchLists(queryClient, fn);
  const create = useMutation<SavedLoadout, LoadoutsApiError, SavedLoadoutData>({
    networkMode: "always",
    mutationFn: async (data) => {
      const { loadout } = await api<{ loadout: unknown }>("/api/loadouts", {
        method: "POST",
        body: JSON.stringify(data),
      });
      const parsed = parseSavedLoadout(loadout);
      if (!parsed) throw new LoadoutsApiError(500, "Server returned an unreadable loadout");
      return parsed;
    },
    onSuccess: (saved) => patchList((list) => [saved, ...list.filter((l) => l.id !== saved.id)]),
  });

  /** Stores all of them or none, returned in the order given. */
  const createMany = useMutation<SavedLoadout[], LoadoutsApiError, readonly SavedLoadoutData[]>({
    networkMode: "always",
    mutationFn: async (data) => {
      const { loadouts } = await api<{ loadouts: unknown[] }>("/api/loadouts", {
        method: "POST",
        body: JSON.stringify({ loadouts: data }),
      });
      const parsed = loadouts.map(parseSavedLoadout);
      if (!parsed.every((l) => l !== null)) {
        throw new LoadoutsApiError(500, "Server returned an unreadable loadout");
      }
      return parsed as SavedLoadout[];
    },
    onSuccess: (saved) => patchList((list) => [...saved, ...list]),
  });

  const update = useMutation<SavedLoadout, LoadoutsApiError, Edit>({
    networkMode: "always",
    mutationFn: (edit) => saveEdit(queryClient, edit),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (target: string | readonly string[]) => deleteLoadouts(queryClient, target),
  });

  const updateAsync = update.mutateAsync;
  const setTag = useCallback(
    (id: string, tag: string, present: boolean): TagEditResult => {
      const rows = queryClient.getQueryData<SavedLoadout[]>(LOADOUTS_QUERY_KEY);
      const current = rows && projectLoadouts(rows).find((l) => l.id === id);
      if (!current) return { status: "unchanged" };
      const result = editLoadoutTag(current.loadout, tag, present);
      if (result.status === "applied") {
        void updateAsync({ id, tag, present }).catch(reportLoadoutError(toast));
      }
      return result;
    },
    [queryClient, updateAsync],
  );

  return { create, createMany, update, remove, setTag };
}

// A duplicate can appear before the server assigns its row id. Only the card lists
// show these previews, never set assignments, the optimizer or bulk selection.
const noPreviews: readonly SavedLoadout[] = [];
const previews = createStore(noPreviews);
export function useCreatingLoadouts() {
  return useStore(previews, noPreviews);
}

/** Reserve names through pending creates, renames and deletes, including a delete that rolls back. */
export function loadoutNames(client: QueryClient) {
  const rows = client.getQueryData<SavedLoadout[]>(LOADOUTS_QUERY_KEY) ?? [];
  return [...rows, ...projectLoadouts(rows), ...previews.get()].map((row) => row.loadout.name);
}

export const isCreating = (row: SavedLoadout) => row.id.startsWith("creating-");

export async function createWithPreview(
  create: (data: SavedLoadoutData) => Promise<SavedLoadout>,
  data: SavedLoadoutData,
) {
  const now = Date.now();
  const preview = { ...data, id: `creating-${crypto.randomUUID()}`, createdAt: now, updatedAt: now };
  previews.set([preview, ...previews.get()]);
  try {
    return await create(data);
  } finally {
    previews.set(previews.get().filter((p) => p !== preview));
  }
}
