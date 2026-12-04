"use client";

import { useState, type ReactElement, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Copy01Icon,
  LinkSquare02Icon,
  Loading03Icon,
  Shirt01Icon,
  SparklesIcon,
} from "@hugeicons/core-free-icons";
import { useQueryClient } from "@tanstack/react-query";
import { TooltipLabel } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { toast, type PendingToast } from "@/lib/toast";
import { FavoriteHeart } from "@/components/favorite-heart";
import type { BuildFavorites } from "@/components/builder/build-favorites";
import { cn } from "@/lib/utils";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { ArmoryCharacter } from "@/lib/armory/fetch";
import { isSyntheticClassItemId } from "@/lib/armory/exotic-class-perks";
import { isDreamersBondId } from "@/lib/armory/dreamers-bond";
import { CLASS_NAMES } from "@/lib/armory/stats";
import type { StatModHashes } from "@/lib/dim/mod-hashes";
import {
  buildDimLoadout,
  buildDimLoadoutUrl,
  buildTuningPlacement,
  defaultLoadoutName,
  type DimLoadout,
} from "@/lib/dim/loadout-link";
import type { LoadoutDetailsValues } from "@/components/loadouts/loadout-editor-drawer";
import { useLoadoutMutations, type LoadoutsApiError } from "@/lib/loadouts/use-loadouts";
import { commitLoadout } from "@/lib/loadouts/commit";
import { mergeBuildIntoLoadout, updateLookups } from "@/lib/loadouts/update-from-build";
import type { SaveTarget } from "@/components/builder/save-loadout-drawer";
import {
  LOADOUT_SCHEMA_VERSION,
  type DimSubclassInput,
  type QueryOrigin,
  type SavedLoadout,
  type SavedLoadoutData,
} from "@/lib/loadouts/types";
import type { Manifest } from "@/lib/manifest/load";
import {
  equipItemRef,
  lastPlayedCharacter,
  postEquipRequest,
  vaultedNote,
} from "@/lib/bungie/equip-client";
import { planSpares } from "@/lib/bungie/equip-plan";
import type { OptimizerLoadout } from "@/lib/optimizer/types";

export type { DimSubclassInput } from "@/lib/loadouts/types";

/**
 * The query origin paired with the shown result (see `QueryOrigin`) — the configuration
 * a shown build's actions act on. Rows read this only on user action (click), never
 * during render.
 */
export type GetBuilderState = () => QueryOrigin;

export interface BuildActionProps {
  characters: ArmoryCharacter[];
  statModHashes: StatModHashes[] | null;
  tuningPlugHashes: Map<string, number> | null;
  artificeModHashes: (number | undefined)[] | null;
  getBuilderState: GetBuilderState;
  manifest?: Manifest;
  insertablePlugs?: ReadonlySet<number>;
  onEquipped?: () => void;
  pieceMap: ReadonlyMap<string, ArmorPiece>;
  /** Open the Dream build modal on this build (absent = no Dream build button). */
  onDream?: (loadout: OptimizerLoadout) => void;
  /** The linked saved loadout this build can update (Optimize on /loadouts), if any. */
  updateTarget?: SavedLoadout;
}

const SaveLoadoutDrawer = dynamic(
  () =>
    import("@/components/builder/save-loadout-drawer").then(
      (m) => m.SaveLoadoutDrawer,
    ),
  { ssr: false },
);

export interface BuildSaveRequest {
  loadout: OptimizerLoadout;
  pieces: (ArmorPiece | undefined)[];
  livePieces: ArmorPiece[];
  buildClass: number | undefined;
  defaultName: string;
  subclassItemHash?: number;
  artifacts?: ArmoryCharacter["artifacts"];
  target: SaveTarget;
  makeDimLoadout: (name: string, notes: string | undefined, target: SaveTarget) => DimLoadout;
  savedData: (dim: DimLoadout) => SavedLoadoutData;
}

const NOOP_MAKE_DIM = (): DimLoadout => {
  throw new Error("SaveLoadoutDrawer opened without a save request");
};
const EMPTY_PIECES: ArmorPiece[] = [];
const DEFAULT_TARGET: SaveTarget = { kind: "new" };

/**
 * One shared Save drawer + mutation observer for the whole build list (instead of 50×
 * per-card copies). Mounted closed from the start so the dynamic chunk loads off the
 * first-click path instead of hitting React's ~300ms Suspense reveal throttle.
 */
export function BuildSaveDrawerHost({
  request,
  session,
  open,
  onOpenChange,
  manifest,
  insertablePlugs,
  tuningPlugHashes,
}: {
  request: BuildSaveRequest | null;
  session: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  manifest?: Manifest;
  insertablePlugs?: ReadonlySet<number>;
  tuningPlugHashes: Map<string, number> | null;
}) {
  const { create: createLoadout, update: updateLoadout } = useLoadoutMutations();

  if (!manifest) return null;

  const saveError = (pending: PendingToast) => (err: LoadoutsApiError) =>
    pending.error(
      err.notConfigured
        ? "Saving needs loadout storage — set DATABASE_URL (see .env.example)"
        : err.message,
    );

  const persist = (dim: DimLoadout, values: LoadoutDetailsValues, target: SaveTarget) => {
    if (!request) return;
    const data = commitLoadout(request.savedData(dim), manifest, values);
    if (target.kind === "update") {
      const pending = toast.loading("Updating loadout");
      updateLoadout.mutate(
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
    createLoadout.mutate(data, {
      onSuccess: () => {
        onOpenChange(false);
        pending.success("Loadout saved", "Find it under the Loadouts tab");
      },
      onError: saveError(pending),
    });
  };

  return (
    <SaveLoadoutDrawer
      open={open}
      onOpenChange={onOpenChange}
      session={request ? session : 0}
      pieces={request?.livePieces ?? EMPTY_PIECES}
      manifest={manifest}
      insertablePlugs={insertablePlugs}
      tuningPlacement={
        request && tuningPlugHashes
          ? buildTuningPlacement(request.loadout, request.pieces, tuningPlugHashes)
          : undefined
      }
      buildClass={request?.buildClass}
      defaultName={request?.defaultName ?? ""}
      subclassItemHash={request?.subclassItemHash}
      artifacts={request?.artifacts}
      target={request?.target ?? DEFAULT_TARGET}
      makeDimLoadout={request?.makeDimLoadout ?? NOOP_MAKE_DIM}
      pending={updateLoadout.isPending ? "update" : createLoadout.isPending ? "new" : null}
      onSubmit={persist}
    />
  );
}

/**
 * Footer of a build card, collapsed or expanded: favorite its pieces, copy the piece
 * IDs as a DIM search, hand the build to DIM's loadout editor, or pull the pieces to a
 * character and equip them. All need every piece still present in the armory (a
 * refetch can drop instances from stale results); favoriting tags the ones that are.
 */
export function BuildActions({
  loadout,
  pieces,
  exoticName,
  setBadges,
  characters,
  statModHashes,
  tuningPlugHashes,
  artificeModHashes,
  getBuilderState,
  manifest,
  onEquipped,
  pieceMap,
  onDream,
  onRequestSave,
  updateTarget,
  favorites,
}: {
  loadout: OptimizerLoadout;
  pieces: (ArmorPiece | undefined)[];
  exoticName?: string;
  setBadges: { name: string; count: number }[];
  favorites: BuildFavorites;
  onRequestSave: (request: BuildSaveRequest) => void;
} & BuildActionProps) {
  const queryClient = useQueryClient();
  const [equipping, setEquipping] = useState(false);

  const resolved = pieces.filter((p): p is ArmorPiece => p !== undefined);
  const complete = resolved.length === loadout.pieceIds.length;
  // Dreamer's Bond is omitted from saved/DIM/equip lists (empty class-item slot).
  // A theoretical exotic class item still needs a real instance.
  const livePieces = resolved.filter((p) => !isDreamersBondId(p.instanceId));
  const hasBlockingSynthetic = resolved.some(
    (p) =>
      isSyntheticClassItemId(p.instanceId) && !isDreamersBondId(p.instanceId),
  );
  const buildClass = resolved[0]?.classType;
  const targetCharacter = lastPlayedCharacter(characters, buildClass);

  const missingTitle = !complete
    ? "Refresh your gear — a piece in this build is missing"
    : hasBlockingSynthetic
      ? "Theoretical class item — equip / DIM need a real instance"
      : undefined;

  const canActOnItems = complete && !hasBlockingSynthetic;
  const hasModHashes = Boolean(
    statModHashes && tuningPlugHashes && artificeModHashes,
  );

  const defaultName = (subclass: DimSubclassInput | undefined) =>
    defaultLoadoutName({
      exoticName,
      subclassName: subclass?.name,
      sets: setBadges,
      total: loadout.total,
    });

  /** The dim-api object for this build (shared by Open in DIM and Save). */
  const makeDimLoadout = (name: string, notes?: string) => {
    const { targets, setBonuses, subclass } = getBuilderState();
    return buildDimLoadout({
      loadout,
      pieces: livePieces,
      classType: buildClass ?? 3,
      targets,
      statModHashes: statModHashes!,
      tuningPlugHashes: tuningPlugHashes!,
      artificeModHashes: artificeModHashes!,
      subclass:
        subclass?.itemHash !== undefined
          ? {
              itemHash: subclass.itemHash,
              fragmentHashes: subclass.fragmentHashes,
              socketStart: subclass.socketStart,
            }
          : undefined,
      name,
      notes,
      setBonuses,
      artifactUnlocks: targetCharacter?.artifactUnlocks,
    });
  };

  const openInDim = () => {
    if (!canActOnItems || !hasModHashes) return;
    const url = buildDimLoadoutUrl(makeDimLoadout(defaultName(getBuilderState().subclass)));
    window.open(url, "_blank", "noopener,noreferrer");
  };

  // Saving allows a theoretical exotic class-item roll: it's stored hash-only (no
  // instance id). Dreamer's Bond is omitted entirely (empty class-item slot).
  const canSave = complete && hasModHashes;

  /**
   * The DIM loadout to save as `target`: this build, or — updating — this build's armor,
   * stat mods and fragments merged into the saved loadout (see mergeBuildIntoLoadout).
   */
  const dimLoadoutFor = (name: string, notes: string | undefined, target: SaveTarget) => {
    const dim = makeDimLoadout(name, notes);
    if (target.kind === "new" || !manifest) return dim;
    const { subclass } = getBuilderState();
    return mergeBuildIntoLoadout(
      target.loadout.loadout,
      dim,
      subclass?.itemHash !== undefined
        ? { itemHash: subclass.itemHash, fragmentHashes: subclass.fragmentHashes }
        : undefined,
      updateLookups(manifest, dim.classType, (id) => pieceMap.get(id)),
    );
  };

  /** The row to store for `dim`: this build's optimizer result and builder state. */
  const savedData = (dim: DimLoadout): SavedLoadoutData => {
    dim.equipped = dim.equipped.map((item) =>
      item.id !== undefined && isSyntheticClassItemId(item.id)
        ? { hash: item.hash }
        : item,
    );
    const { builderSnapshot } = getBuilderState();
    return {
      version: LOADOUT_SCHEMA_VERSION,
      loadout: dim,
      optimizer: loadout,
      ...(builderSnapshot ? { builder: builderSnapshot } : {}),
    };
  };

  const openSave = () => {
    if (!canSave || !manifest) return;
    const { subclass } = getBuilderState();
    onRequestSave({
      loadout,
      pieces,
      livePieces,
      buildClass,
      defaultName: updateTarget?.loadout.name ?? defaultName(subclass),
      subclassItemHash: subclass?.itemHash,
      artifacts: targetCharacter?.artifacts,
      target: updateTarget ? { kind: "update", loadout: updateTarget } : { kind: "new" },
      makeDimLoadout: dimLoadoutFor,
      savedData,
    });
  };

  const copyItemIds = async () => {
    if (!canActOnItems) return;
    const query = livePieces.map((p) => `id:'${p.instanceId}'`).join(" OR ");
    try {
      await navigator.clipboard.writeText(query);
      toast.success("Item IDs copied — paste into DIM search");
    } catch {
      toast.error("Couldn't copy to clipboard");
    }
  };

  const equip = async () => {
    if (!canActOnItems || !targetCharacter || equipping) return;
    setEquipping(true);
    const where = `your ${CLASS_NAMES[buildClass ?? -1] ?? "character"}`;
    const pending = toast.loading(`Equipping build on ${where}`);
    try {
      const items = livePieces.map(equipItemRef);
      const results = await postEquipRequest(
        {
          characterId: targetCharacter.id,
          items,
          spares: planSpares(pieceMap.values(), items, targetCharacter.id),
        },
        { queryClient, failureMessage: "Equip failed", notify: pending },
      );
      if (!results) return;

      const failed = results.filter((r) => !r.ok);
      const vaultedIds = results.flatMap((r) => r.vaulted ?? []);
      if (failed.length === 0) {
        pending.success(
          `Equipped on ${where}`,
          vaultedIds.length
            ? vaultedNote(vaultedIds, (id) => pieceMap.get(id)?.name ?? "a piece")
            : undefined,
        );
        onEquipped?.();
      } else {
        const names = failed.map((f) => {
          const piece = resolved.find((p) => p.instanceId === f.itemInstanceId);
          return `${piece?.name ?? "Unknown piece"}: ${f.message ?? "failed"}`;
        });
        pending.warning(`Some items didn't equip — ${names.join("; ")}`);
        onEquipped?.();
      }
    } catch {
      pending.error("Equip failed — check your connection and try again");
    } finally {
      setEquipping(false);
    }
  };

  return (
    // Figma 18:6865 footer: icon actions that open to their label, then the emphatic
    // "Save as loadout", all on one line. Narrow touch cards (phones) tighten the gaps,
    // and anything still too wide wraps rather than painting buttons over each other.
    <div className="flex flex-wrap items-center justify-end gap-2 p-2 normal:p-3 pointer-coarse:@max-[26rem]/build:gap-1">
      {onDream && (
        <RevealAction className="mr-auto">
          <Button variant="outline" onClick={() => onDream(loadout)} className="gap-0 px-2">
            <HugeiconsIcon icon={SparklesIcon} aria-hidden />
            <RevealLabel touch="always">
              Dream<span className="pointer-coarse:@max-[26rem]/build:hidden"> build</span>
            </RevealLabel>
          </Button>
        </RevealAction>
      )}
      <RevealAction>
        <TooltipLabel
          label={favorites.total === 0 ? "Refresh your gear — a piece in this build is missing" : undefined}
          disabled={favorites.total === 0}
        >
          <Button
            variant="outline"
            onClick={favorites.toggle}
            disabled={favorites.total === 0}
            aria-pressed={favorites.all}
            className="gap-0 px-2"
          >
            <FavoriteHeart filled={favorites.all} className="size-4" />
            {/* Icon only on touch: the heart's fill shows its state, and the footer has
                no room for a fifth open label. */}
            <RevealLabel touch="never">
              {favorites.all ? "Unfavorite these pieces" : "Favorite these pieces"}
            </RevealLabel>
          </Button>
        </TooltipLabel>
      </RevealAction>
      <RevealAction>
        <TooltipLabel
          label={
            missingTitle ??
            (targetCharacter
              ? undefined
              : `No ${CLASS_NAMES[buildClass ?? -1] ?? "matching"} character`)
          }
          disabled={!canActOnItems || !targetCharacter || equipping}
        >
          <Button
            variant="outline"
            onClick={equip}
            disabled={!canActOnItems || !targetCharacter || equipping}
            className="gap-0 px-2"
          >
            <HugeiconsIcon
              icon={equipping ? Loading03Icon : Shirt01Icon}
              className={equipping ? "animate-spin" : undefined}
              aria-hidden
            />
            <RevealLabel>Equip items</RevealLabel>
          </Button>
        </TooltipLabel>
      </RevealAction>
      <RevealAction>
        <TooltipLabel label={missingTitle} disabled={!canActOnItems}>
          <Button
            variant="outline"
            onClick={copyItemIds}
            disabled={!canActOnItems}
            className="gap-0 px-2"
          >
            <HugeiconsIcon icon={Copy01Icon} aria-hidden />
            <RevealLabel>Copy item IDs</RevealLabel>
          </Button>
        </TooltipLabel>
      </RevealAction>
      <RevealAction>
        <TooltipLabel
          label={missingTitle}
          disabled={!canActOnItems || !hasModHashes}
        >
          <Button
            variant="outline"
            onClick={openInDim}
            disabled={!canActOnItems || !hasModHashes}
            className="gap-0 px-2"
          >
            <HugeiconsIcon icon={LinkSquare02Icon} aria-hidden />
            <RevealLabel>Open in DIM</RevealLabel>
          </Button>
        </TooltipLabel>
      </RevealAction>
      <TooltipLabel
        label={
          !complete
            ? missingTitle
            : updateTarget
              ? `Put this build in ${updateTarget.loadout.name}, or save it as a new loadout`
              : undefined
        }
        disabled={!canSave}
      >
        <Button variant="emphatic" onClick={openSave} disabled={!canSave}>
          {/* Room for the Dream build label, which stays open on touch screens. */}
          {updateTarget ? (
            <span>
              Update<span className="pointer-coarse:@max-[26rem]/build:hidden"> loadout</span>
            </span>
          ) : (
            <span>
              Save<span className="pointer-coarse:@max-[26rem]/build:hidden"> as loadout</span>
            </span>
          )}
        </Button>
      </TooltipLabel>
    </div>
  );
}

/**
 * Hover / focus scope for an icon action whose label slides open. It sits outside the
 * tooltip so a disabled button (no pointer events of its own) still opens on hover.
 */
function RevealAction({ children, className }: { children: ReactElement; className?: string }) {
  return <span className={cn("group/reveal inline-flex", className)}>{children}</span>;
}

/**
 * The label of a RevealAction button: zero-width until hovered or focused. Touch screens
 * can't hover, so there the labels stay open once the build card is wide enough for all
 * of them (46rem: measured with every `"wide"` label open), an `"always"` label (Dream
 * build, which has no other way in) always does, and a `"never"` one stays shut.
 */
function RevealLabel({
  children,
  touch = "wide",
}: {
  children: ReactNode;
  touch?: "always" | "wide" | "never";
}) {
  return (
    <span
      className={cn(
        "grid grid-cols-[0fr] transition-[grid-template-columns] duration-200 ease-out group-has-focus-visible/reveal:grid-cols-[1fr] group-hover/reveal:grid-cols-[1fr] motion-reduce:transition-none",
        touch === "always" && "pointer-coarse:grid-cols-[1fr]",
        touch === "wide" && "pointer-coarse:@min-[46rem]/build:grid-cols-[1fr]",
      )}
    >
      <span className="overflow-hidden">
        <span className="block pr-1 pl-1.5">{children}</span>
      </span>
    </span>
  );
}
