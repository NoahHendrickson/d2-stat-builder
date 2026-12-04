"use client";

import dynamic from "next/dynamic";
import type { ArmorPiece } from "@/lib/armory/normalize";
import { buildTuningPlacement, type DimLoadout } from "@/lib/dim/loadout-link";
import type { LoadoutDetailsValues } from "@/components/loadouts/loadout-editor-drawer";
import type { SaveLoadoutRequest, SaveTarget } from "@/components/builder/save-loadout-drawer";
import { commitLoadout } from "@/lib/loadouts/commit";
import type { SavedLoadoutData } from "@/lib/loadouts/types";
import { useLoadoutMutations, type LoadoutsApiError } from "@/lib/loadouts/use-loadouts";
import type { Manifest } from "@/lib/manifest/load";
import type { OptimizerLoadout } from "@/lib/optimizer/types";
import { toast, type PendingToast } from "@/lib/toast";
import { useLazyDialog } from "@/lib/lazy-dialog";

const SaveLoadoutDrawer = dynamic(
  () => import("@/components/builder/save-loadout-drawer").then((m) => m.SaveLoadoutDrawer),
  { ssr: false },
);

/** What a build card hands the Save drawer when its Save is clicked. */
export interface BuildSaveRequest
  extends Omit<SaveLoadoutRequest, "session" | "pieces" | "tuningPlacement"> {
  loadout: OptimizerLoadout;
  /** The build's pieces as the optimizer placed them, for the tuning placement. */
  pieces: (ArmorPiece | undefined)[];
  /** The same pieces resolved against the live armory. */
  livePieces: ArmorPiece[];
  /** The loadout data to store for a DIM loadout. */
  savedData: (dim: DimLoadout) => SavedLoadoutData;
}

const saveError = (pending: PendingToast) => (err: LoadoutsApiError) =>
  pending.error(
    err.notConfigured
      ? "Saving needs loadout storage — set DATABASE_URL (see .env.example)"
      : err.message,
  );

/**
 * One Save drawer and one set of loadout mutations for the whole build list, instead of
 * one per card. `drawer` is a lazy dialog (see lib/lazy-dialog.ts), rendered from the
 * start and empty until `requestSave` opens it for a build.
 */
export function useBuildSaveDrawer({
  manifest,
  insertablePlugs,
  tuningPlugHashes,
}: {
  manifest?: Manifest;
  insertablePlugs?: ReadonlySet<number>;
  tuningPlugHashes: Map<string, number> | null;
}) {
  const dialog = useLazyDialog<BuildSaveRequest>();
  const { data: request, onOpenChange } = dialog;
  const { create, update } = useLoadoutMutations();

  const persist = (dim: DimLoadout, values: LoadoutDetailsValues, target: SaveTarget) => {
    if (!request || !manifest) return;
    const data = commitLoadout(request.savedData(dim), manifest, values);
    if (target.kind === "update") {
      const pending = toast.loading("Updating loadout");
      update.mutate(
        { id: target.loadout.id, data },
        {
          onSuccess: (saved) => {
            onOpenChange(false);
            pending.success("Loadout updated", `${saved.loadout.name} has this build's armor now`);
          },
          onError: saveError(pending),
        },
      );
      return;
    }
    const pending = toast.loading("Saving loadout");
    create.mutate(data, {
      onSuccess: () => {
        onOpenChange(false);
        pending.success("Loadout saved", "Find it under the Loadouts tab");
      },
      onError: saveError(pending),
    });
  };

  const drawer = manifest ? (
    <SaveLoadoutDrawer
      open={dialog.open}
      onOpenChange={onOpenChange}
      request={
        request && {
          ...request,
          session: dialog.session,
          pieces: request.livePieces,
          tuningPlacement: tuningPlugHashes
            ? buildTuningPlacement(request.loadout, request.pieces, tuningPlugHashes)
            : undefined,
        }
      }
      manifest={manifest}
      insertablePlugs={insertablePlugs}
      pending={update.isPending ? "update" : create.isPending ? "new" : null}
      onSubmit={persist}
    />
  ) : null;

  return { requestSave: dialog.show, drawer };
}
