"use client";

import { createContext, use, useMemo, useState, type ReactNode } from "react";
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

/**
 * The page's shared mutations and one card's pending flag: `run` ignores clicks while its
 * request is out and toasts `errorTitle` if it fails.
 */
function useFarmEntryAction() {
  const runners = use(FarmListMutationsContext);
  if (!runners) throw new Error("Farm list actions need a FarmListMutationsProvider");
  const [pending, setPending] = useState(false);
  const run = (request: (r: FarmListActionRunners) => Promise<unknown>, errorTitle: string) => {
    if (pending) return;
    setPending(true);
    void request(runners)
      .catch((err: unknown) => toast.error(errorTitle, err instanceof Error ? err.message : undefined))
      .finally(() => setPending(false));
  };
  return { pending, run };
}

export function RemoveButton({ entry, label }: { entry: FarmEntry; label: string }) {
  const { pending, run } = useFarmEntryAction();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() => run((r) => r.remove(entry.id), "Couldn't remove it from your Farm list")}
    >
      {label}
    </Button>
  );
}

function KeepOrRejectButtons({ entry }: { entry: FarmEntry }) {
  const { pending, run } = useFarmEntryAction();
  const patch = (body: FarmPatch, errorTitle: string) =>
    run((r) => r.patch({ id: entry.id, patch: body }), errorTitle);
  return (
    <>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() => patch({ reject: true }, "Couldn't put it back on your Farm list")}
      >
        Not this one
      </Button>
      <Button variant="outline" disabled={pending} onClick={() => patch({ done: true }, "Couldn't mark it done")}>
        Done
      </Button>
    </>
  );
}

/**
 * A new drop can be kept (Done, which leaves it on the list as a record) or sent back to
 * waiting (Not this one). A record can only be cleared.
 */
export function ObtainedActions({ entry }: { entry: FarmEntry }) {
  if (isFarmDone(entry)) return <RemoveButton entry={entry} label="Remove" />;
  return <KeepOrRejectButtons entry={entry} />;
}
