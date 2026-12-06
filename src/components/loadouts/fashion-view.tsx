"use client";

import { memo, useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLatest } from "@/lib/use-latest";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, Copy01Icon, Delete02Icon, Loading03Icon, Share08Icon, TShirtIcon } from "@hugeicons/core-free-icons";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { ARMOR_BUCKETS, CLASS_NAMES } from "@/lib/armory/stats";
import { characterForClass, mostRecentCharacter } from "@/lib/armory/character-for-class";
import type { Manifest } from "@/lib/manifest/load";
import { toast } from "@/lib/toast";
import { useUnsavedChangesGuard } from "@/lib/navigation/unsaved-changes";
import { applyOutfit } from "@/lib/loadouts/apply-client";
import {
  fashionFromEquipped,
  importedOutfitDraft,
  outfitData,
  savedOutfitDraft,
  ownedExotics,
  wornExotic,
  type OutfitDraft,
  type OutfitExotic,
} from "@/lib/loadouts/outfits";
import { OutfitExoticPicker } from "@/components/loadouts/outfit-exotic-picker";
import { OutfitCard, type ShaderToAll } from "@/components/loadouts/outfit-card";
import { CharacterEmblemTabs } from "@/components/builder/class-emblem-tabs";
import { copyShareLink } from "@/lib/loadouts/share-client";
import { uniqueLoadoutName } from "@/lib/loadouts/equipped-gear";
import type { SavedLoadout, SavedLoadoutData } from "@/lib/loadouts/types";
import { ANY_CLASS } from "@/lib/inventory/buckets";
import { useLoadoutMutations, useOutfits, withLoadoutToast } from "@/lib/loadouts/use-loadouts";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/loadouts/confirm-dialog";

const classLabel = (classType: number) => CLASS_NAMES[classType] ?? "Any class";

/** Something that would throw the new outfit away, waiting for the player to confirm. */
type Pending = { label: string; go: () => void } | null;

/** Memoized saved-outfit card so edits to one outfit (or a new draft) don't re-render siblings. */
const SavedOutfitCard = memo(function SavedOutfitCard({
  outfit,
  draft,
  exotic,
  exotics,
  armory,
  manifest,
  shaderToAll,
  hasCharacter,
  applyingThis,
  applyDisabled,
  blocked,
  onCommit,
  onCopyFromEquipped,
  onApply,
  onShare,
  onDuplicate,
  onDelete,
}: {
  outfit: SavedLoadout;
  draft: OutfitDraft;
  exotic: OutfitExotic | undefined;
  exotics: readonly OutfitExotic[];
  armory: Armory;
  manifest: Manifest;
  shaderToAll: ShaderToAll;
  hasCharacter: boolean;
  applyingThis: boolean;
  applyDisabled: boolean;
  blocked: string | undefined;
  onCommit: (id: string, next: OutfitDraft) => void;
  onCopyFromEquipped: (id: string, draft: OutfitDraft) => void;
  onApply: (data: SavedLoadoutData | null, id: string) => void;
  onShare: (data: SavedLoadoutData) => void;
  onDuplicate: (data: SavedLoadoutData) => void;
  onDelete: (outfit: SavedLoadout) => void;
}) {
  const data = outfitData(draft);
  const handleChange = useCallback(
    (next: OutfitDraft) => onCommit(outfit.id, next),
    [onCommit, outfit.id],
  );
  return (
    <OutfitCard
      draft={draft}
      onChange={handleChange}
      exotic={exotic}
      exotics={exotics}
      armory={armory}
      manifest={manifest}
      shaderToAll={shaderToAll}
      actions={
        <Button
          variant="emphatic"
          className="flex-1"
          aria-label={`Apply ${outfit.loadout.name}`}
          onClick={() => onApply(data, outfit.id)}
          disabled={applyDisabled}
          title={blocked}
        >
          {applyingThis && (
            <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
          )}
          Apply
        </Button>
      }
      menu={
        <>
          <DropdownMenuItem
            onClick={() => onCopyFromEquipped(outfit.id, draft)}
            disabled={!hasCharacter}
          >
            <HugeiconsIcon icon={TShirtIcon} aria-hidden />
            Copy from equipped
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => data && onShare(data)}>
            <HugeiconsIcon icon={Share08Icon} aria-hidden />
            Share
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => data && onDuplicate(data)}>
            <HugeiconsIcon icon={Copy01Icon} aria-hidden />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(outfit)}>
            <HugeiconsIcon icon={Delete02Icon} aria-hidden />
            Delete
          </DropdownMenuItem>
        </>
      }
    />
  );
});

/**
 * The Fashion tab: outfits, which are loadouts with only fashion, as a grid of cards edited
 * in place. Each card's exotic, ornaments and shaders open their pickers right there; a
 * saved outfit saves each change as it's made. A new outfit (or a shared one) waits as a
 * card with Save and Discard. Apply puts an outfit on what the chosen character wears now,
 * and never moves any gear.
 */
export function FashionView({
  armory,
  provisional = false,
  manifest,
  onArmoryChanged,
  refreshArmory,
  incoming,
}: {
  armory: Armory;
  provisional?: boolean;
  manifest: Manifest;
  onArmoryChanged: () => void;
  /** Re-reads the profile: Apply dresses what the character wears now, not the page's copy. */
  refreshArmory: () => Promise<RefreshResult>;
  /** A shared or DIM outfit to open as a new, unsaved one. */
  incoming?: SavedLoadoutData | null;
}) {
  const queryClient = useQueryClient();
  const loadouts = useOutfits();
  const { create, update, remove } = useLoadoutMutations();
  const outfits = useMemo(
    () => [...(loadouts.data ?? [])].sort((a, b) => a.loadout.name.localeCompare(b.loadout.name)),
    [loadouts.data],
  );

  // The character picker at the top (as on the In-game tab) picks the class whose outfits
  // show, and the character Apply dresses: the last played one to start with.
  const [characterId, setCharacterId] = useState<string | undefined>(
    () => mostRecentCharacter(armory.characters)?.id,
  );
  const character: ArmoryCharacter | undefined =
    armory.characters.find((c) => c.id === characterId) ?? mostRecentCharacter(armory.characters);
  const selectedClass = character?.classType ?? ANY_CLASS;
  // The class's outfits, and shader-only ones for any class.
  const visible = useMemo(
    () => outfits.filter((o) => o.loadout.classType === selectedClass || o.loadout.classType === ANY_CLASS),
    [outfits, selectedClass],
  );
  const savedDrafts = useMemo(
    () => new Map(visible.map((o) => [o.id, savedOutfitDraft(o)])),
    [visible],
  );

  // A new or shared outfit, not saved yet: one at a time, first in the grid.
  const [fresh, setFresh] = useState<OutfitDraft | null>(null);
  // Edits to saved outfits still on their way to the server, by id, so a pick shows at once.
  const [sending, setSending] = useState<Record<string, OutfitDraft>>({});
  const [pending, setPending] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<SavedLoadout | null>(null);
  const [saving, setSaving] = useState(false);
  // The outfit being applied, by id.
  const [applying, setApplying] = useState<string | null>(null);
  // The shader picker's "Apply to all slots": stays checked between openings, on every card.
  const [shaderToAll, setShaderToAll] = useState(false);

  const dirty = fresh !== null;
  /** Run `go` now, or once the player agrees to drop the unsaved outfit. */
  const guard = (label: string, go: () => void) => (dirty ? setPending({ label, go }) : go());
  const askToLeave = (go: () => void) => setPending({ label: "leave", go });
  useUnsavedChangesGuard(dirty, askToLeave);

  // A shared or DIM outfit opens as a new one, unsaved (adjusted while rendering: it's
  // state derived from the prop, not an effect).
  const [takenIncoming, setTakenIncoming] = useState<SavedLoadoutData | null>(null);
  if (incoming && incoming !== takenIncoming) {
    setTakenIncoming(incoming);
    const next = importedOutfitDraft(incoming);
    // Show it on a character of its class, when there is one.
    const owner = next.classType === ANY_CLASS ? undefined : characterForClass(armory.characters, next.classType);
    const openIt = () => {
      if (owner) setCharacterId(owner.id);
      setFresh(next);
    };
    if (dirty) setPending({ label: "open the shared outfit", go: openIt });
    else openIt();
  }

  /** Pick a character; another class shows its own outfits (asking first if one is unsaved). */
  const selectCharacter = (id: string) => {
    const next = armory.characters.find((c) => c.id === id);
    if (!next || next.classType === selectedClass) {
      setCharacterId(id);
      return;
    }
    guard(`switch to your ${classLabel(next.classType)}`, () => {
      setCharacterId(id);
      setFresh(null);
    });
  };

  const exotics = useMemo(() => ownedExotics(armory.pieces), [armory.pieces]);
  /** The exotic as a display name and icon, from the armory or (if it's gone) the manifest. */
  const exoticInfo = useCallback(
    (itemHash: number | undefined): OutfitExotic | undefined => {
      if (itemHash === undefined) return undefined;
      const owned = exotics.find((e) => e.itemHash === itemHash);
      if (owned) return owned;
      const def = manifest.def("DestinyInventoryItemDefinition", itemHash);
      const bucket = def?.inventory?.bucketTypeHash as keyof typeof ARMOR_BUCKETS | undefined;
      const slot = bucket !== undefined ? ARMOR_BUCKETS[bucket] : undefined;
      if (!def || !slot) return undefined;
      const { name, icon } = def.displayProperties;
      return { itemHash, name, icon, slot, classType: def.classType ?? ANY_CLASS };
    },
    [exotics, manifest],
  );

  /** New outfit: a card built around the picked exotic (or none), saved once it has a pick. */
  const newOutfit = (picked: OutfitExotic | null) =>
    guard("start a new outfit", () =>
      setFresh({
        loadoutId: crypto.randomUUID(),
        name: picked ? `${picked.name} look` : "New outfit",
        classType: picked?.classType ?? selectedClass,
        ...(picked ? { exoticHash: picked.itemHash } : {}),
      }),
    );

  const latestRef = useLatest({
    armory,
    character,
    manifest,
    outfits,
    onArmoryChanged,
    refreshArmory,
    create,
    update,
  });

  /** A saved outfit's edit: shown at once, saved right away. */
  const commit = useCallback(
    (id: string, next: OutfitDraft) => {
      const data = outfitData(next);
      if (!data) {
        toast.info("An outfit needs a pick", "Keep at least one ornament or shader, or delete the outfit");
        return;
      }
      setSending((s) => ({ ...s, [id]: next }));
      // Whatever happens, a later edit stays shown until its own save is back.
      const settle = () =>
        setSending((s) => {
          if (s[id] !== next) return s;
          const rest = { ...s };
          delete rest[id];
          return rest;
        });
      latestRef.current.update.mutateAsync({ id, data }).then(settle, (e: unknown) => {
        settle();
        toast.error("Couldn't save the outfit", e instanceof Error ? e.message : undefined);
      });
    },
    [latestRef],
  );

  /** Copy from equipped: what the character wears now. An outfit with no exotic takes the worn one. */
  const fromEquipped = useCallback(
    (draft: OutfitDraft): OutfitDraft | undefined => {
      const { armory: curArmory, character: curChar } = latestRef.current;
      if (!curChar) return undefined;
      const modsByBucket = fashionFromEquipped(curArmory.pieces, curChar.id, draft.classType);
      if (!modsByBucket) {
        toast.info("Nothing to copy", "Refresh your gear and try again");
        return undefined;
      }
      const worn =
        draft.exoticHash === undefined && draft.classType !== ANY_CLASS
          ? wornExotic(curArmory.pieces, curChar.id)
          : undefined;
      return { ...draft, modsByBucket, ...(worn ? { exoticHash: worn.itemHash } : {}) };
    },
    [latestRef],
  );

  const copyFromEquippedToSaved = useCallback(
    (id: string, draft: OutfitDraft) => {
      const next = fromEquipped(draft);
      if (next) commit(id, next);
    },
    [fromEquipped, commit],
  );

  const saveFresh = async () => {
    const sent = fresh;
    const data = sent && outfitData(sent);
    if (!data) return;
    setSaving(true);
    await withLoadoutToast("Saving outfit", () => create.mutateAsync(data), () => {
      // An edit made while it saved stays as a new card.
      setFresh((now) => (now === sent ? null : now));
      return "Outfit saved";
    });
    setSaving(false);
  };

  const apply = useCallback(
    async (outfit: SavedLoadoutData | null, key: string) => {
      const {
        armory: curArmory,
        character: curChar,
        manifest: curManifest,
        refreshArmory: curRefresh,
        onArmoryChanged: curChanged,
      } = latestRef.current;
      if (!outfit || !curChar) return;
      setApplying(key);
      try {
        const outcome = await applyOutfit({
          outfit,
          characterId: curChar.id,
          armory: curArmory,
          refreshArmory: curRefresh,
          manifest: curManifest,
          queryClient,
        });
        if (outcome) curChanged();
      } catch {
        toast.error("Apply failed — check your connection and try again");
      } finally {
        setApplying(null);
      }
    },
    [latestRef, queryClient],
  );

  const applySaved = useCallback(
    (data: SavedLoadoutData | null, id: string) => {
      void apply(data, id);
    },
    [apply],
  );

  const duplicate = useCallback(
    (data: SavedLoadoutData) => {
      const { outfits: curOutfits, create: curCreate } = latestRef.current;
      const name = uniqueLoadoutName(data.loadout.name, curOutfits.map((o) => o.loadout.name));
      const copy: SavedLoadoutData = { ...data, loadout: { ...data.loadout, id: crypto.randomUUID(), name } };
      void withLoadoutToast("Duplicating outfit", () => curCreate.mutateAsync(copy), () => "Outfit duplicated");
    },
    [latestRef],
  );
  const share = useCallback((data: SavedLoadoutData) => {
    copyShareLink(window.location.origin, data).then(
      (longBecause) =>
        toast.success(
          "Share link copied",
          longBecause ? `${longBecause}, so this one is long` : "Anyone with the link can import a copy",
        ),
      () => toast.error("Couldn't copy to clipboard"),
    );
  }, []);
  const confirmDelete = () => {
    const target = deleting;
    if (!target) return;
    void withLoadoutToast("Deleting outfit", () => remove.mutateAsync(target.id), () => {
      setDeleting(null);
      return "Outfit deleted";
    });
  };

  // The class's outfits, those built around an exotic first (by exotic, so a legacy and an
  // Armor 3.0 copy sit together), then ones without, then shader-only ones for any class.
  const listed = useMemo(
    () =>
      visible
        .map((outfit) => {
          const draft = sending[outfit.id] ?? savedDrafts.get(outfit.id)!;
          return { outfit, draft, exotic: exoticInfo(draft.exoticHash) };
        })
        .sort((a, b) => {
          const rank = (x: typeof a) => (x.outfit.loadout.classType === ANY_CLASS ? 2 : x.exotic ? 0 : 1);
          return (
            rank(a) - rank(b) ||
            (a.exotic?.name ?? "").localeCompare(b.exotic?.name ?? "") ||
            a.outfit.loadout.name.localeCompare(b.outfit.loadout.name)
          );
        }),
    [visible, sending, savedDrafts, exoticInfo],
  );
  /** Why an outfit of this class can't be applied now, if it can't. */
  const applyBlockedFor = (outfitClass: number) =>
    provisional
      ? "Refreshing your gear from Bungie…"
      : !character
        ? "No character on this account"
        : outfitClass !== ANY_CLASS && character.classType !== outfitClass
          ? `Pick your ${classLabel(outfitClass)} above to apply this outfit`
          : undefined;
  const shaderAll = useMemo<ShaderToAll>(
    () => ({ checked: shaderToAll, onCheckedChange: setShaderToAll }),
    [shaderToAll],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="max-w-2xl shrink-0">
        <CharacterEmblemTabs characters={armory.characters} value={character?.id ?? ""} onChange={selectCharacter} />
      </div>
      <div className="d2-scroll -m-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-1">
        <nav aria-label="Outfits" className="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(15.5rem,1fr))] gap-3">
          <OutfitExoticPicker
            exotics={exotics}
            classType={selectedClass}
            onPick={newOutfit}
            trigger={
              <button
                type="button"
                className="d2-brackets d2-hover-ring text-muted-foreground hover:text-foreground hover:bg-foreground/6 data-[popup-open]:bg-foreground/6 flex min-h-44 cursor-pointer flex-col items-center justify-center gap-1.5 bg-black/10 text-sm outline-none transition-[color,background-color,outline-offset] focus-visible:ring-1 focus-visible:ring-outline-strong"
              >
                <HugeiconsIcon icon={Add01Icon} aria-hidden />
                New outfit
              </button>
            }
          />

          {fresh && (
            <OutfitCard
              draft={fresh}
              onChange={setFresh}
              exotic={exoticInfo(fresh.exoticHash)}
              exotics={exotics}
              armory={armory}
              manifest={manifest}
              shaderToAll={shaderAll}
              note="Not saved yet. Pick an ornament or shader, then Save."
              actions={
                <>
                  <Button variant="outline" onClick={() => setFresh(null)} disabled={saving}>
                    Discard
                  </Button>
                  <Button
                    variant="emphatic"
                    className="flex-1"
                    onClick={() => void saveFresh()}
                    disabled={saving || !outfitData(fresh)}
                  >
                    {saving && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
                    Save
                  </Button>
                </>
              }
              menu={
                <DropdownMenuItem
                  onClick={() => {
                    const next = fromEquipped(fresh);
                    if (next) setFresh(next);
                  }}
                  disabled={!character}
                >
                  <HugeiconsIcon icon={TShirtIcon} aria-hidden />
                  Copy from equipped
                </DropdownMenuItem>
              }
            />
          )}

          {loadouts.isLoading && <p className="text-muted-foreground col-span-full px-1 text-sm">Loading outfits…</p>}
          {loadouts.isError && (
            <p className="text-destructive col-span-full px-1 text-sm">
              {loadouts.error.notConfigured
                ? "Loadout storage isn't configured — set DATABASE_URL"
                : `Couldn't load your outfits: ${loadouts.error.message}`}
            </p>
          )}
          {!loadouts.isLoading && !loadouts.isError && visible.length === 0 && !fresh && (
            <p className="text-muted-foreground col-span-full px-1 text-sm">
              No outfits yet. Start one from an exotic, then pick an ornament and a shader for each armor slot. Apply
              puts them on whatever you wear.
            </p>
          )}

          {listed.map(({ outfit, draft, exotic }) => {
            const blocked = applyBlockedFor(outfit.loadout.classType);
            return (
              <SavedOutfitCard
                key={outfit.id}
                outfit={outfit}
                draft={draft}
                exotic={exotic}
                exotics={exotics}
                armory={armory}
                manifest={manifest}
                shaderToAll={shaderAll}
                hasCharacter={character !== undefined}
                applyingThis={applying === outfit.id}
                applyDisabled={applying !== null || blocked !== undefined}
                blocked={blocked}
                onCommit={commit}
                onCopyFromEquipped={copyFromEquippedToSaved}
                onApply={applySaved}
                onShare={share}
                onDuplicate={duplicate}
                onDelete={setDeleting}
              />
            );
          })}
        </nav>
        <p className="text-muted-foreground shrink-0 px-1 text-xs">
          A slot left empty isn&apos;t changed by Apply. Apply never swaps armor: it dresses what your character wears,
          and the exotic&apos;s ornament goes on whichever exotic you wear in that slot.
        </p>

        <ConfirmDialog
          open={pending !== null}
          onOpenChange={(o) => !o && setPending(null)}
          title="Discard the new outfit?"
          description={`${fresh?.name.trim() || "The new outfit"} hasn't been saved. Discard it to ${pending?.label ?? "continue"}?`}
          confirmLabel="Discard"
          cancelLabel="Keep it"
          onConfirm={() => {
            const go = pending?.go;
            setPending(null);
            // Dropped now, so leaving doesn't ask again; whatever `go` opens replaces it.
            setFresh(null);
            go?.();
          }}
        />
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(o) => !o && setDeleting(null)}
          title="Delete outfit?"
          description={deleting ? `“${deleting.loadout.name}” will be removed. Loadouts it was copied into keep their fashion.` : undefined}
          confirmLabel="Delete"
          busy={remove.isPending}
          onConfirm={confirmDelete}
        />
      </div>
    </div>
  );
}
