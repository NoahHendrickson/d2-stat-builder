"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { isFarmDone, type FarmEntry, type FarmPatch } from "@/lib/farm-list/types";
import { useFarmListMutations } from "@/lib/farm-list/use-farm-list";
import { toast } from "@/lib/toast";

type FarmListMutations = ReturnType<typeof useFarmListMutations>;
interface FarmListActionRunners {
  remove: FarmListMutations["remove"]["mutateAsync"];
  patch: FarmListMutations["patch"]["mutateAsync"];
}
const FarmListMutationsContext = createContext<FarmListActionRunners | null>(null);

/** Shares one set of farm-list mutations across every card instead of 4 useMutation hooks per card. */
export function FarmListMutationsProvider({
  value,
  children,
}: {
  value: FarmListMutations;
  children: ReactNode;
}) {
  const remove = value.remove.mutateAsync;
  const patch = value.patch.mutateAsync;
  const runners = useMemo(() => ({ remove, patch }), [remove, patch]);
  return <FarmListMutationsContext value={runners}>{children}</FarmListMutationsContext>;
}

function RemoveButtonInner({
  entry,
  label,
  remove,
}: {
  entry: FarmEntry;
  label: string;
  remove: FarmListActionRunners["remove"];
}) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = pendingId === entry.id;
  const run = () => {
    if (pending) return;
    const { id } = entry;
    setPendingId(id);
    void remove(id)
      .catch((err: unknown) =>
        toast.error("Couldn't remove it from your Farm list", err instanceof Error ? err.message : undefined),
      )
      .finally(() => setPendingId((cur) => (cur === id ? null : cur)));
  };
  return (
    <Button variant="outline" disabled={pending} onClick={run}>
      {label}
    </Button>
  );
}

function StandaloneRemoveButton({ entry, label }: { entry: FarmEntry; label: string }) {
  const { remove } = useFarmListMutations();
  return <RemoveButtonInner entry={entry} label={label} remove={remove.mutateAsync} />;
}

export function RemoveButton({ entry, label }: { entry: FarmEntry; label: string }) {
  const shared = useContext(FarmListMutationsContext);
  if (shared) return <RemoveButtonInner entry={entry} label={label} remove={shared.remove} />;
  return <StandaloneRemoveButton entry={entry} label={label} />;
}

function ObtainedActionsInner({
  entry,
  patch,
}: {
  entry: FarmEntry;
  patch: FarmListActionRunners["patch"];
}) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = pendingId === entry.id;
  const run = (body: FarmPatch, errorTitle: string) => {
    if (pending) return;
    const { id } = entry;
    setPendingId(id);
    void patch({ id, patch: body })
      .catch((err: unknown) => toast.error(errorTitle, err instanceof Error ? err.message : undefined))
      .finally(() => setPendingId((cur) => (cur === id ? null : cur)));
  };
  return (
    <>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() => run({ reject: true }, "Couldn't put it back on your Farm list")}
      >
        Not this one
      </Button>
      <Button variant="outline" disabled={pending} onClick={() => run({ done: true }, "Couldn't mark it done")}>
        Done
      </Button>
    </>
  );
}

function StandaloneObtainedActions({ entry }: { entry: FarmEntry }) {
  const { patch } = useFarmListMutations();
  return <ObtainedActionsInner entry={entry} patch={patch.mutateAsync} />;
}

/**
 * A new drop can be kept (Done, which leaves it on the list as a record) or sent back to
 * waiting (Not this one). A record can only be cleared.
 */
export function ObtainedActions({ entry }: { entry: FarmEntry }) {
  const shared = useContext(FarmListMutationsContext);
  if (isFarmDone(entry)) return <RemoveButton entry={entry} label="Remove" />;
  if (shared) return <ObtainedActionsInner entry={entry} patch={shared.patch} />;
  return <StandaloneObtainedActions entry={entry} />;
}
