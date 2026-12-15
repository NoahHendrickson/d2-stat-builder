"use client";

import { TooltipLabel } from "@/components/ui/tooltip";
import {
  useCallback,
  type ComponentProps,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRouter } from "next/navigation";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  ArrowUpDownIcon,
  CheckListIcon,
  Delete02Icon,
  FileImportIcon,
  MoreVerticalIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { toast } from "@/lib/toast";
import type { Armory } from "@/lib/armory/fetch";
import type { Manifest } from "@/lib/manifest/load";
import { SUBCLASSES, type Subclass } from "@/lib/armory/fragments";
import { CLASS_NAMES, STAT_HASH_TO_INDEX } from "@/lib/armory/stats";
import {
  balancedTuningIconFromManifest,
  statIconsFromManifest,
} from "@/lib/manifest/stat-icons";
import {
  loadSelections,
  replaceSelections,
} from "@/lib/builder/selection-storage";
import { useQueryClient } from "@tanstack/react-query";
import {
  createWithPreview,
  loadoutNames,
  isCreating,
  useCreatingLoadouts,
  reportLoadoutError,
  useLoadoutMutations,
  useLoadouts,
  useOutfits,
  withLoadoutToast,
} from "@/lib/loadouts/use-loadouts";
import {
  collectHashtags,
  collectSetBonusHashes,
  duplicateName,
  filterLoadouts,
  LOADOUT_LIST_SORT_OPTIONS,
  sortSavedLoadouts,
  type LoadoutListSortKey,
} from "@/lib/loadouts/list";
import { copyShareLink } from "@/lib/loadouts/share-client";
import { useSharedImport } from "@/lib/loadouts/use-shared-import";
import { isFashionOnly } from "@/lib/loadouts/fashion";
import { countMajorStatMods, isMajorStatMod } from "@/lib/dim/mod-hashes";
import { selectionsForLoadout } from "@/lib/loadouts/load-in-builder";
import { setOptimizingLoadout } from "@/lib/loadouts/optimizing-loadout";
import { loadoutSubclass, withLoadoutSubclass } from "@/lib/loadouts/subclass";
import {
  LOADOUT_SCHEMA_VERSION,
  MAX_TAGS,
  type SavedLoadout,
  type SavedLoadoutData,
} from "@/lib/loadouts/types";
import { FilterMultiselect } from "@/components/armor-table/filter-multiselect";
import { SetFilterMenu } from "@/components/set-menu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, SearchClearButton } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGearBlocked, useGearJob } from "@/lib/loadouts/gear-job";
import { ConfirmDialog } from "@/components/loadouts/confirm-dialog";
import { InGameDeleteDialog } from "@/components/loadouts/ingame-delete-dialog";
import { InGameImportDialog } from "@/components/loadouts/ingame-import-dialog";
import { DimImportDialog } from "@/components/loadouts/dim-import-dialog";
import { type ModsSection } from "@/lib/loadouts/mod-placement";
import { commitEditedLoadout } from "@/lib/loadouts/commit";
import { resolveLoadout } from "@/lib/loadouts/resolve";
import {
  editorModsFor,
  useLoadoutEditorSections,
} from "@/components/loadouts/use-loadout-editor-sections";
import { LoadoutRow } from "@/components/loadouts/loadout-row";
import { LoadoutsNameColumn } from "@/components/loadouts/loadouts-name-column";
import { EquippedGearCard } from "@/components/loadouts/equipped-gear-card";
import { useEquippedGear } from "@/components/loadouts/use-equipped-gear";
import { useCurrentRow } from "@/components/loadouts/use-current-row";
import { useMinWidth } from "@/lib/use-min-width";
import {
  LoadoutEditorDrawer,
  type LoadoutDetailsValues,
} from "@/components/loadouts/loadout-editor-drawer";

type DialogState =
  | { kind: "none" }
  | { kind: "edit"; loadout: SavedLoadout; mods?: ModsSection }
  | { kind: "delete"; loadout: SavedLoadout }
  | { kind: "delete-many"; ids: string[] }
  | { kind: "delete-all" }
  | { kind: "import-ingame" }
  | { kind: "import-dim" }
  | { kind: "delete-ingame" };

const SUBCLASS_OPTIONS = SUBCLASSES.map((sc) => ({ value: sc, label: sc }));

/** Card height with the breakdown closed (wide layout); every card is remeasured. */
const ESTIMATED_ROW_HEIGHT_PX = 300;
/** Vertical gap between cards. */
const ROW_GAP_PX = 12;

/**
 * The loadouts page body (Figma 69:865): search, then the count with sort / filter
 * menus, and the virtualized card list. Rows scroll inside this section, so the
 * search and filters stay pinned above them.
 */
export function LoadoutsList({
  armory,
  provisional = false,
  manifest,
  onArmoryChanged,
  onFashionImport,
}: {
  armory: Armory;
  /** `armory` is last visit's copy; applying a loadout waits for the live profile. */
  provisional?: boolean;
  manifest: Manifest;
  onArmoryChanged: () => void;
  /** A shared or DIM loadout with only fashion: it opens on the Fashion tab instead. */
  onFashionImport?: (data: SavedLoadoutData) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const creating = useCreatingLoadouts();
  const loadouts = useLoadouts(true);
  const { create, update, remove, setTag } = useLoadoutMutations();
  const setRun = useGearJob("set-run");
  const savingSlot = useGearJob("equip")?.savingSlot;
  const busyLabel = useGearBlocked();

  const [query, setQuery] = useState("");
  // The filter pass runs on the deferred value so typing never waits on it.
  const deferredQuery = useDeferredValue(query);
  const [classFilter, setClassFilter] = useState<number[]>([]);
  const [subclassFilter, setSubclassFilter] = useState<Subclass[]>([]);
  const [setFilter, setSetFilter] = useState<number[]>([]);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [sortKey, setSortKey] = useState<LoadoutListSortKey>("created");
  const [dialog, setDialog] = useState<DialogState>({ kind: "none" });
  // Expanded rows, by id — kept here (not in the row) so it survives virtualization.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  // Select mode: cards grow checkboxes for bulk delete. Only picks that are still
  // shown count, so a filter change never deletes something off screen.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const togglePicked = useCallback((id: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  // A share link lands here (#s=<code>, or an older #import=<json> / ?import=<json>);
  // offer to save a copy.
  const sharedImport = useSharedImport();
  // A loadout found through Import DIM loadout goes through the same review drawer.
  const [dimImport, setDimImport] = useState<SavedLoadoutData | null>(null);
  const pendingImport = dimImport
    ? {
        data: dimImport,
        key: dimImport.loadout.id,
        title: "Review DIM loadout",
        dismiss: () => setDimImport(null),
      }
    : sharedImport.data && {
        data: sharedImport.data,
        key: sharedImport.key ?? undefined,
        title: "Import shared loadout",
        dismiss: sharedImport.dismiss,
      };
  const importData = pendingImport?.data ?? null;
  // An outfit isn't reviewed here: the Fashion tab opens it as a new, unsaved outfit. A DIM
  // import is routed when it resolves (below); a share link when its data arrives.
  const sharedOutfit = sharedImport.data && isFashionOnly(sharedImport.data.loadout) ? sharedImport.data : null;
  const dismissShared = sharedImport.dismiss;
  useEffect(() => {
    if (!sharedOutfit || !onFashionImport) return;
    onFashionImport(sharedOutfit);
    dismissShared();
  }, [sharedOutfit, onFashionImport, dismissShared]);
  const importOpen = importData !== null && importData !== sharedOutfit && dialog.kind === "none";

  const pieceMap = useMemo(
    () => new Map(armory.pieces.map((p) => [p.instanceId, p])),
    [armory.pieces],
  );
  const weaponMap = useMemo(
    () => new Map((armory.weapons ?? []).map((w) => [w.instanceId, w])),
    [armory.weapons],
  );
  const statIcons = useMemo(() => statIconsFromManifest(manifest), [manifest]);
  const balancedTuningIcon = useMemo(
    () => balancedTuningIconFromManifest(manifest),
    [manifest],
  );
  const ownedClasses = useMemo(
    () =>
      [...new Set(armory.characters.map((c) => c.classType))].filter(
        (c) => CLASS_NAMES[c] !== undefined,
      ),
    [armory.characters],
  );

  const savedRows = useMemo(() => loadouts.data ?? [], [loadouts.data]);
  const all = useMemo(
    () => selecting ? savedRows : [...creating.filter((l) => !isFashionOnly(l.loadout)), ...savedRows],
    [creating, savedRows, selecting],
  );
  // Outfits live on the Fashion tab; the editor's Choose outfit lists them.
  const outfits = useOutfits().data;
  // Captured once per mount: relative "edited … ago" labels don't need to tick.
  const [now] = useState(() => Date.now());
  const hashtags = useMemo(() => collectHashtags(all), [all]);
  const setBonusOptions = useMemo(() => {
    // How many loadouts ask for each set, shown beside it in the menu.
    const uses = new Map<number, number>();
    for (const l of all) {
      for (const hash of collectSetBonusHashes([l])) uses.set(hash, (uses.get(hash) ?? 0) + 1);
    }
    return collectSetBonusHashes(all)
      .map((hash) => ({
        hash,
        name:
          manifest.def("DestinyEquipableItemSetDefinition", hash)?.displayProperties
            ?.name ?? `Set ${hash}`,
        count: uses.get(hash) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [all, manifest]);
  const shown = useMemo(
    () =>
      sortSavedLoadouts(
        filterLoadouts(all, {
          query: deferredQuery,
          classTypes: classFilter,
          subclasses: subclassFilter,
          setHashes: setFilter,
          tags: tagFilter,
          setName: (hash) =>
            manifest.def("DestinyEquipableItemSetDefinition", hash)?.displayProperties
              ?.name,
        }),
        sortKey,
      ),
    [all, deferredQuery, classFilter, subclassFilter, setFilter, tagFilter, sortKey, manifest],
  );

  const pickedShown = useMemo(
    () => shown.filter((l) => picked.has(l.id)).map((l) => l.id),
    [shown, picked],
  );
  const allShownPicked = shown.length > 0 && pickedShown.length === shown.length;

  // The name column (wide screens only) beside the cards.
  const showIndex = useMinWidth(1024);

  // Row callbacks take the loadout as an argument and are memoized so the rows
  // (React.memo) only re-render when their own data changes.

  // A failed submission can be resumed even if another card is already open.
  const submissions = useRef(new Map<string, SavedLoadout>());
  const openEdit = useCallback(
    (saved: SavedLoadout) => {
      const loadout = submissions.current.get(saved.id) ?? saved;
      submissions.current.delete(saved.id);
      setDialog({
        kind: "edit",
        loadout,
        mods: editorModsFor(loadout, pieceMap, weaponMap, manifest, armory.insertablePlugs),
      });
    },
    [pieceMap, weaponMap, manifest, armory.insertablePlugs],
  );
  const equipped = useEquippedGear({
    armory,
    lookups: { pieceMap, weaponMap, manifest },
    loadouts: all,
    enabled: showIndex,
  });
  // Nothing equips or reads gear from last visit's copy of the armory.
  const gearBlockedLabel = provisional ? "Refreshing your gear from Bungie…" : undefined;
  const openDelete = useCallback(
    (saved: SavedLoadout) => setDialog({ kind: "delete", loadout: saved }),
    [],
  );

  const editLoadout = (values: LoadoutDetailsValues) => {
    if (dialog.kind !== "edit") return;
    const data = commitEditedLoadout(dialog.loadout, values, manifest, dialog.mods);
    const { id, createdAt, updatedAt } = dialog.loadout;
    const submitted = { ...data, id, createdAt, updatedAt };
    submissions.current.set(id, submitted);
    const closed = { kind: "none" } as const;
    setDialog(closed);
    void withLoadoutToast(
      "Saving loadout",
      () => update.mutateAsync({ id, data }),
      () => "Loadout updated",
    ).then((ok) => {
      if (submissions.current.get(id) !== submitted) return;
      if (ok) {
        submissions.current.delete(id);
        return;
      }
      // Don't replace a newer dialog or open a drawer over another tab.
      if (new URLSearchParams(window.location.search).get("view")) return;
      const mods = editorModsFor(submitted, pieceMap, weaponMap, manifest, armory.insertablePlugs);
      setDialog((current) => current === closed ? { kind: "edit", loadout: submitted, mods } : current);
    });
  };

  const deleteLoadout = () => {
    if (dialog.kind !== "delete") return;
    setDialog({ kind: "none" });
    void withLoadoutToast(
      "Deleting loadout",
      () => remove.mutateAsync(dialog.loadout.id),
      () => "Loadout deleted",
    );
  };

  const deleteMany = () => {
    if (dialog.kind !== "delete-many" && dialog.kind !== "delete-all") return;
    const everything = dialog.kind === "delete-all";
    const ids = everything ? savedRows.map((l) => l.id) : dialog.ids;
    setDialog({ kind: "none" });
    stopSelecting();
    const pending = toast.loading(everything ? "Deleting all loadouts" : "Deleting loadouts");
    void remove.mutateAsync(ids).then((deleted) => {
      if (deleted.length !== ids.length) pending.warning(`Deleted ${deleted.length} of ${ids.length} loadouts`);
      else pending.success(`${deleted.length} ${deleted.length === 1 ? "loadout" : "loadouts"} deleted`);
    }, reportLoadoutError(pending));
  };

  const createAsync = create.mutateAsync;
  const duplicateLoadout = useCallback(
    (saved: SavedLoadout) => {
      // Read the names at click time (not via a dependency) so this callback — and with
      // it every memoized row — doesn't change identity after each mutation.
      const existingNames = loadoutNames(queryClient);
      const data: SavedLoadoutData = {
        version: LOADOUT_SCHEMA_VERSION,
        loadout: {
          ...saved.loadout,
          name: duplicateName(saved.loadout.name, existingNames),
        },
        ...(saved.optimizer ? { optimizer: saved.optimizer } : {}),
        ...(saved.builder ? { builder: saved.builder } : {}),
        ...(saved.modPlacement ? { modPlacement: saved.modPlacement } : {}),
      };
      void withLoadoutToast("Duplicating loadout", () => createWithPreview(createAsync, data), () => "Loadout duplicated");
    },
    [createAsync, queryClient],
  );

  // One request per loadout, last slot first: the list shows the newest on top, so the
  // first slot lands on top and the rest follow in slot order.
  const importInGame = async (datas: SavedLoadoutData[]) => {
    const pending = toast.loading(
      datas.length === 1 ? "Importing loadout" : `Importing ${datas.length} loadouts`,
    );
    let saved = 0;
    try {
      for (const data of [...datas].reverse()) {
        await createAsync(data);
        saved++;
      }
      pending.success(saved === 1 ? "Loadout imported" : `${saved} loadouts imported`);
    } catch (err) {
      const e = err as { notConfigured: boolean; message: string };
      if (saved === 0) reportLoadoutError(pending)(e);
      else pending.error(`Imported ${saved} of ${datas.length}`, e.message);
    }
  };

  const importLoadout = ({ name, notes, subclass }: LoadoutDetailsValues) => {
    if (!importData) return;
    const data: SavedLoadoutData = {
      ...importData,
      loadout: {
        ...importData.loadout,
        name,
        ...(notes ? { notes } : { notes: undefined }),
      },
    };
    void withLoadoutToast(
      "Importing loadout",
      () => createAsync(withLoadoutSubclass(data, subclass, manifest)),
      () => {
        pendingImport?.dismiss();
        return "Loadout imported";
      },
    );
  };

  const shareLoadout = useCallback((saved: SavedLoadout) => {
    copyShareLink(window.location.origin, saved).then(
      (longBecause) =>
        toast.success(
          "Share link copied",
          longBecause
            ? `${longBecause}, so this one is long`
            : "Anyone with the link can import a copy",
        ),
      () => toast.error("Couldn't copy to clipboard"),
    );
  }, []);

  const setLoadoutTag = useCallback(
    (saved: SavedLoadout, tag: string, present: boolean) => {
      const result = setTag(saved.id, tag, present);
      if (result.status !== "refused") return;
      toast.error(
        result.reason === "cap"
          ? `A loadout can have at most ${MAX_TAGS} tags`
          : result.reason === "overflow"
            ? "Notes are too long to add that tag"
            : "That's not a valid tag",
      );
    },
    [setTag],
  );

  /**
   * "Optimize": push the loadout's stat targets, exotic, set bonuses, fragments,
   * and major-mod count into the optimizer and show it. The optimizer remembers the
   * loadout so a build can update it in place.
   */
  const optimizeLoadout = useCallback(
    (saved: SavedLoadout) => {
      const exoticName = manifest.def(
        "DestinyInventoryItemDefinition",
        saved.loadout.parameters.exoticArmorHash,
      )?.displayProperties?.name;
      const resolved = resolveLoadout(saved.loadout, pieceMap, manifest);
      replaceSelections(
        selectionsForLoadout(saved, loadSelections(), {
          statHashToIndex: STAT_HASH_TO_INDEX,
          exoticName,
          subclass: resolved.subclass,
          pieces: resolved.armor.flatMap((a) => (a.piece ? [a.piece] : [])),
          major: countMajorStatMods(saved.loadout.parameters.mods, (hash) =>
            isMajorStatMod(manifest.def("DestinyInventoryItemDefinition", hash)),
          ),
        }),
      );
      setOptimizingLoadout(saved);
      router.push("/");
    },
    [manifest, pieceMap, router],
  );

  const editorLoadout = dialog.kind === "edit" ? dialog.loadout : undefined;
  const editorMods = dialog.kind === "edit" ? dialog.mods : undefined;
  const {
    weapons: editorWeapons,
    artifact: editorArtifact,
    subclass: editorSubclass,
    fashion: editorFashion,
  } = useLoadoutEditorSections(editorLoadout, armory, pieceMap, manifest);
  const importSubclass = useMemo(() => {
    if (!importData || importData.loadout.classType >= 3) return undefined;
    return {
      manifest,
      classType: importData.loadout.classType,
      initial: loadoutSubclass(importData.loadout),
    };
  }, [importData, manifest]);

  const sortLabel =
    LOADOUT_LIST_SORT_OPTIONS.find((o) => o.key === sortKey)?.label ?? "Sort";
  const classOptions = useMemo(
    () => ownedClasses.map((c) => ({ value: c, label: CLASS_NAMES[c] })),
    [ownedClasses],
  );
  const setOptions = useMemo(
    () => setBonusOptions.map((o) => ({ value: o.hash, label: o.name, count: o.count })),
    [setBonusOptions],
  );
  const tagOptions = useMemo(
    () =>
      [...new Set([...hashtags, ...tagFilter])].map((t) => ({
        value: t,
        label: `#${t}`,
      })),
    [hashtags, tagFilter],
  );
  const countLabel = loadouts.isPending
    ? "Loading…"
    : shown.length === all.length
      ? `${all.length} ${all.length === 1 ? "Loadout" : "Loadouts"}`
      : `${shown.length} of ${all.length} loadouts`;

  // What shows instead of the cards, when there are none to show.
  const listMessage = loadouts.isError
    ? loadouts.error.notConfigured
      ? "Loadout storage isn't configured on this deployment yet — set DATABASE_URL (see .env.example)."
      : `Couldn't load your loadouts — ${loadouts.error.message}`
    : loadouts.isPending
      ? "Loading your loadouts…"
      : all.length === 0
        ? showIndex
          ? "No saved loadouts yet. Save your equipped gear from the list, or expand a build in the optimizer and choose Save."
          : "No saved loadouts yet. Expand a build in the optimizer and choose Save."
        : shown.length === 0
          ? "No loadouts match."
          : null;

  // What every row shares, built once so each memoized LoadoutRow skips renders the
  // list makes for other reasons.
  const rowProps = useMemo<LoadoutRowShared>(
    () => ({
      onToggle: toggleExpanded,
      pieceMap,
      weaponMap,
      weapons: armory.weapons,
      fashionUnlocks: armory.fashionUnlocks,
      provisional,
      incomplete: armory.incomplete,
      busyLabel,
      manifest,
      characters: armory.characters,
      statIcons,
      balancedTuningIcon,
      now,
      onEdit: openEdit,
      onDuplicate: duplicateLoadout,
      onDelete: openDelete,
      onShare: shareLoadout,
      onOptimize: optimizeLoadout,
      onArmoryChanged,
      allTags: hashtags,
      onSetTag: setLoadoutTag,
      onSelect: togglePicked,
    }),
    [
      toggleExpanded,
      pieceMap,
      weaponMap,
      armory.weapons,
      armory.fashionUnlocks,
      provisional,
      armory.incomplete,
      busyLabel,
      manifest,
      armory.characters,
      statIcons,
      balancedTuningIcon,
      now,
      openEdit,
      duplicateLoadout,
      openDelete,
      shareLoadout,
      optimizeLoadout,
      onArmoryChanged,
      hashtags,
      setLoadoutTag,
      togglePicked,
    ],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-60 sm:max-w-sm">
          <HugeiconsIcon icon={Search01Icon}
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 -translate-y-1/2"
            aria-hidden
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your loadouts"
            aria-label="Search loadouts (names, notes, set bonuses, or #hashtags)"
            className="pl-8 pr-8"
          />
          {query.length > 0 && <SearchClearButton onClick={() => setQuery("")} />}
        </div>

        <FilterMultiselect
          label="Class"
          allLabel="All classes"
          options={classOptions}
          value={classFilter}
          onChange={setClassFilter}
          className="max-w-56"
        />
        <FilterMultiselect
          label="Subclass"
          allLabel="All subclasses"
          options={SUBCLASS_OPTIONS}
          value={subclassFilter}
          onChange={setSubclassFilter}
          className="max-w-56"
        />
        {(setBonusOptions.length > 0 || setFilter.length > 0) && (
          <SetFilterMenu
            label="Set bonus"
            allLabel="All set bonuses"
            options={setOptions}
            value={setFilter}
            onChange={setSetFilter}
            className="max-w-64"
          />
        )}
        {(hashtags.length > 0 || tagFilter.length > 0) && (
          <FilterMultiselect
            label="Tag"
            allLabel="All tags"
            searchable
            options={tagOptions}
            value={tagFilter}
            onChange={setTagFilter}
            className="max-w-56"
          />
        )}

        <div className="ml-auto flex items-center gap-3">
          <span className="text-muted-foreground text-sm tabular-nums" aria-live="polite">
            {countLabel}
          </span>
          <DropdownMenu>
            <TooltipLabel label={`Sort by ${sortLabel}`}>
              <DropdownMenuTrigger
                render={<Button variant="default" size="icon" />}
                aria-label={`Sort by ${sortLabel}`}
              >
                <HugeiconsIcon icon={ArrowUpDownIcon} aria-hidden />
              </DropdownMenuTrigger>
            </TooltipLabel>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                {LOADOUT_LIST_SORT_OPTIONS.map((o) => (
                  <DropdownMenuCheckboxItem
                    key={o.key}
                    checked={sortKey === o.key}
                    onCheckedChange={() => setSortKey(o.key)}
                  >
                    {o.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <TooltipLabel label="More">
              <DropdownMenuTrigger
                render={<Button variant="default" size="icon" />}
                aria-label="More loadout actions"
              >
                <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} aria-hidden />
              </DropdownMenuTrigger>
            </TooltipLabel>
            <DropdownMenuContent align="end" className="w-max min-w-52">
              <DropdownMenuItem
                onClick={() => setDialog({ kind: "import-ingame" })}
                disabled={provisional}
              >
                <HugeiconsIcon icon={FileImportIcon} aria-hidden />
                Import in-game loadout
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog({ kind: "import-dim" })}>
                <HugeiconsIcon icon={FileImportIcon} aria-hidden />
                Import DIM loadout
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setSelecting(true)}
                disabled={selecting || savedRows.length === 0}
              >
                <HugeiconsIcon icon={CheckListIcon} aria-hidden />
                Select loadouts
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {/* Not while an activity set saves: it would race the clears for the same slots. */}
              <DropdownMenuItem
                onClick={() => setDialog({ kind: "delete-ingame" })}
                disabled={provisional || !!savingSlot || setRun !== null}
              >
                <HugeiconsIcon icon={Delete02Icon} aria-hidden />
                Delete in-game loadout
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setDialog({ kind: "delete-all" })}
                disabled={savedRows.length === 0}
              >
                <HugeiconsIcon icon={Delete02Icon} aria-hidden />
                Delete all loadouts
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {selecting && all.length > 0 && (
        <div className="d2-reveal flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              size="lg"
              checked={allShownPicked}
              disabled={shown.length === 0}
              onCheckedChange={(checked) =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  for (const l of shown) {
                    if (checked) next.add(l.id);
                    else next.delete(l.id);
                  }
                  return next;
                })
              }
            />
            Select all
          </label>
          <span className="text-muted-foreground text-sm tabular-nums" aria-live="polite">
            {pickedShown.length} selected
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" onClick={stopSelecting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={pickedShown.length === 0}
              onClick={() => setDialog({ kind: "delete-many", ids: pickedShown })}
            >
              <HugeiconsIcon icon={Delete02Icon} aria-hidden />
              Delete
            </Button>
          </div>
        </div>
      )}

      <LoadoutsScrollBody
        showIndex={showIndex}
        characters={armory.characters}
        gearBlockedLabel={gearBlockedLabel}
        equipped={equipped}
        listMessage={listMessage}
        shown={shown}
        expanded={expanded}
        selecting={selecting}
        picked={picked}
        row={rowProps}
      />

      <LoadoutEditorDrawer
        open={dialog.kind === "edit"}
        onOpenChange={(open) => {
          if (!open && dialog.kind === "edit") {
            submissions.current.delete(dialog.loadout.id);
            setDialog({ kind: "none" });
          }
        }}
        formKey={dialog.kind === "edit" ? dialog.loadout.id : undefined}
        title="Edit loadout"
        description={
          dialog.kind === "edit" && !dialog.mods
            ? "Mods can't be edited while a piece is missing from your inventory."
            : undefined
        }
        submitLabel="Save changes"
        initialName={dialog.kind === "edit" ? dialog.loadout.loadout.name : ""}
        initialNotes={
          dialog.kind === "edit" ? (dialog.loadout.loadout.notes ?? "") : ""
        }
        mods={editorMods}
        subclass={editorSubclass}
        weapons={editorWeapons}
        artifact={editorArtifact}
        fashion={editorFashion && editorMods ? { ...editorFashion, outfits } : undefined}
        onSubmit={editLoadout}
      />
      <ConfirmDialog
        open={dialog.kind === "delete"}
        onOpenChange={(open) => !open && setDialog({ kind: "none" })}
        title="Delete loadout?"
        description={
          dialog.kind === "delete"
            ? `“${dialog.loadout.loadout.name}” will be removed. This can't be undone.`
            : undefined
        }
        confirmLabel="Delete"
        onConfirm={deleteLoadout}
      />
      <ConfirmDialog
        open={dialog.kind === "delete-many" || dialog.kind === "delete-all"}
        onOpenChange={(open) => !open && setDialog({ kind: "none" })}
        title={
          dialog.kind === "delete-all"
            ? `Delete all ${savedRows.length} loadouts?`
            : dialog.kind === "delete-many"
              ? `Delete ${dialog.ids.length} ${dialog.ids.length === 1 ? "loadout" : "loadouts"}?`
              : ""
        }
        description={
          dialog.kind === "delete-all"
            ? "Every saved loadout on your account will be removed. This can't be undone."
            : "The selected loadouts will be removed. This can't be undone."
        }
        confirmLabel={dialog.kind === "delete-all" ? "Delete all" : "Delete"}
        onConfirm={deleteMany}
      />
      {dialog.kind === "import-ingame" && (
        <InGameImportDialog
          open
          onOpenChange={(open) => !open && setDialog({ kind: "none" })}
          characters={armory.characters}
          pieceMap={pieceMap}
          weaponMap={weaponMap}
          manifest={manifest}
          onImport={(datas) => void importInGame(datas)}
        />
      )}
      {dialog.kind === "import-dim" && (
        <DimImportDialog
          manifest={manifest}
          onOpenChange={(open) => !open && setDialog({ kind: "none" })}
          onResolved={(data) => {
            if (isFashionOnly(data.loadout) && onFashionImport) onFashionImport(data);
            else setDimImport(data);
            setDialog({ kind: "none" });
          }}
        />
      )}
      {dialog.kind === "delete-ingame" && (
        <InGameDeleteDialog
          open
          onOpenChange={(open) => !open && setDialog({ kind: "none" })}
          characters={armory.characters}
          manifest={manifest}
        />
      )}
      <LoadoutEditorDrawer
        open={importOpen}
        onOpenChange={(open) => !open && pendingImport?.dismiss()}
        formKey={pendingImport?.key}
        title={pendingImport?.title ?? "Import shared loadout"}
        description="Save a copy of this loadout to your account. Items you don't own will show as missing."
        submitLabel="Import"
        initialName={importData?.loadout.name ?? ""}
        initialNotes={importData?.loadout.notes ?? ""}
        subclass={importSubclass}
        busy={create.isPending}
        onSubmit={importLoadout}
      />
    </div>
  );
}

/**
 * Owns the row virtualizer and active-row tracking so scrolling only re-renders the
 * virtualized viewport and name column, never the filter toolbar or modal dialogs above.
 */
/** The props every LoadoutRow in the list shares. */
type LoadoutRowShared = Omit<ComponentProps<typeof LoadoutRow>, "saved" | "open" | "selected">;

function LoadoutsScrollBody({
  showIndex,
  characters,
  gearBlockedLabel,
  equipped,
  listMessage,
  shown,
  expanded,
  selecting,
  picked,
  row,
}: {
  showIndex: boolean;
  characters: Armory["characters"];
  gearBlockedLabel: string | undefined;
  equipped: ReturnType<typeof useEquippedGear>;
  listMessage: string | null;
  shown: readonly SavedLoadout[];
  expanded: ReadonlySet<string>;
  selecting: boolean;
  picked: ReadonlySet<string>;
  row: LoadoutRowShared;
}) {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => ESTIMATED_ROW_HEIGHT_PX,
    overscan: 6,
    gap: ROW_GAP_PX,
    getItemKey: (index) => shown[index].id,
  });
  const { currentId, jumpTo } = useCurrentRow(virtualizer, shown, showIndex);

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      {showIndex && (
        <LoadoutsNameColumn
          characters={characters}
          blockedLabel={gearBlockedLabel}
          equippedOpenId={equipped.openId}
          onToggleEquipped={equipped.toggle}
          onCloseEquipped={equipped.close}
          loadouts={shown}
          activeId={currentId}
          onJump={jumpTo}
        />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        {equipped.data && equipped.label && (
          <>
            <EquippedGearCard
              data={equipped.data}
              label={equipped.label}
              pieceMap={row.pieceMap}
              weaponMap={row.weaponMap}
              manifest={row.manifest}
              blockedLabel={gearBlockedLabel}
              saving={equipped.saving}
              onSave={() => void equipped.save()}
              onClose={equipped.close}
            />
            {/* Tells the saved loadouts apart from the card above them. */}
            <h2 className="d2-label mt-7 shrink-0">Loadouts</h2>
          </>
        )}
        {listMessage ? (
          <p className="text-muted-foreground text-sm">{listMessage}</p>
        ) : (
          <div
            ref={setScrollEl}
            className="d2-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <div
              className="relative w-full"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((item) => {
                const saved = shown[item.index];
                return (
                  <div
                    key={item.key}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    inert={isCreating(saved)}
                    className="absolute top-0 left-0 w-full"
                    style={{ transform: `translateY(${item.start}px)` }}
                  >
                    <LoadoutRow
                      {...row}
                      saved={saved}
                      open={expanded.has(saved.id)}
                      selected={selecting ? picked.has(saved.id) : undefined}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
