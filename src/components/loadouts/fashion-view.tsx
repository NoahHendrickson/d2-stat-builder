"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLatest } from "@/lib/use-latest";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, Loading03Icon, TShirtIcon } from "@hugeicons/core-free-icons";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { RefreshResult } from "@/lib/armory/use-armory";
import { ARMOR_BUCKETS, CLASS_NAMES } from "@/lib/armory/stats";
import { characterForClass, mostRecentCharacter } from "@/lib/armory/character-for-class";
import type { Manifest } from "@/lib/manifest/load";
import { toast } from "@/lib/toast";
import { useUnsavedChangesGuard } from "@/lib/navigation/unsaved-changes";
import { applyOutfit } from "@/lib/loadouts/apply-client";
import { runGearJob, useGearBlocked } from "@/lib/loadouts/gear-job";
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
import { OutfitCard, SavedOutfitCard, type ShaderToAll } from "@/components/loadouts/outfit-card";
import { CharacterEmblemTabs } from "@/components/builder/class-emblem-tabs";
import { copyShareLink } from "@/lib/loadouts/share-client";
import { uniqueLoadoutName } from "@/lib/loadouts/equipped-gear";
import type { SavedLoadout, SavedLoadoutData } from "@/lib/loadouts/types";
import { ANY_CLASS } from "@/lib/inventory/buckets";
import { isFashionOnly } from "@/lib/loadouts/fashion";
import { createWithPreview, useCreatingLoadouts, useLoadoutMutations, useOutfits, withLoadoutToast } from "@/lib/loadouts/use-loadouts";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/loadouts/confirm-dialog";

const classLabel = (classType: number) => CLASS_NAMES[classType] ?? "Any class";

const manifestExoticCache = new WeakMap<Manifest, Map<number, OutfitExotic | undefined>>();

/** Fallback exotic lookup from the manifest, cached per immutable Manifest instance. */
function manifestExoticInfo(manifest: Manifest, itemHash: number): OutfitExotic | undefined {
  let byHash = manifestExoticCache.get(manifest);
  if (!byHash) {
    byHash = new Map();
    manifestExoticCache.set(manifest, byHash);
  }
  if (byHash.has(itemHash)) return byHash.get(itemHash);
  const def = manifest.def("DestinyInventoryItemDefinition", itemHash);
  const bucket = def?.inventory?.bucketTypeHash as keyof typeof ARMOR_BUCKETS | undefined;
  const slot = bucket !== undefined ? ARMOR_BUCKETS[bucket] : undefined;
  const info =
    def && slot
      ? { itemHash, name: def.displayProperties.name, icon: def.displayProperties.icon, slot, classType: def.classType ?? ANY_CLASS }
      : undefined;
  byHash.set(itemHash, info);
  return info;
}

/** Something that would throw the new outfit away, waiting for the player to confirm. */
type Pending = { label: string; go: () => void } | null;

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
  const loadouts = useOutfits(true);
  const { create, update, remove } = useLoadoutMutations();
  const creating = useCreatingLoadouts();
  const outfits = useMemo(
    () => [...creating.filter((l) => isFashionOnly(l.loadout)), ...(loadouts.data ?? [])]
      .sort((a, b) => a.loadout.name.localeCompare(b.loadout.name)),
    [creating, loadouts.data],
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

  // A new or shared outfit, not saved yet: one at a time, first in the grid.
  const [fresh, setFresh] = useState<OutfitDraft | null>(null);
  // Edits to saved outfits still on their way to the server, by id, so a pick shows at once.
  const [sending, setSending] = useState<Record<string, OutfitDraft>>({});
  const [pending, setPending] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<SavedLoadout | null>(null);
  const [saving, setSaving] = useState(false);
  // The outfit being applied, by id.
  const [applying, setApplying] = useState<string | null>(null);
  const gearBlocked = useGearBlocked();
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
  const exoticsByHash = useMemo(() => new Map(exotics.map((e) => [e.itemHash, e])), [exotics]);
  /** The exotic as a display name and icon, from the armory or (if it's gone) the manifest. */
  const exoticInfo = useCallback(
    (itemHash: number | undefined): OutfitExotic | undefined =>
      itemHash === undefined ? undefined : (exoticsByHash.get(itemHash) ?? manifestExoticInfo(manifest, itemHash)),
    [exoticsByHash, manifest],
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

  const createOutfit = create.mutateAsync;
  const updateOutfit = update.mutateAsync;
  const outfitsRef = useLatest(outfits);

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
      updateOutfit({ id, data }).then(settle, (e: unknown) => {
        settle();
        toast.error("Couldn't save the outfit", e instanceof Error ? e.message : undefined);
      });
    },
    [updateOutfit],
  );

  /** Copy from equipped: what the character wears now. An outfit with no exotic takes the worn one. */
  const fromEquipped = useCallback(
    (draft: OutfitDraft): OutfitDraft | undefined => {
      if (!character) return undefined;
      const modsByBucket = fashionFromEquipped(armory.pieces, character.id, draft.classType);
      if (!modsByBucket) {
        toast.info("Nothing to copy", "Refresh your gear and try again");
        return undefined;
      }
      const worn =
        draft.exoticHash === undefined && draft.classType !== ANY_CLASS
          ? wornExotic(armory.pieces, character.id)
          : undefined;
      return { ...draft, modsByBucket, ...(worn ? { exoticHash: worn.itemHash } : {}) };
    },
    [armory.pieces, character],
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
    await withLoadoutToast("Saving outfit", () => createOutfit(data), () => {
      // An edit made while it saved stays as a new card.
      setFresh((now) => (now === sent ? null : now));
      return "Outfit saved";
    });
    setSaving(false);
  };

  const apply = useCallback(
    (outfit: SavedLoadoutData | null, key: string) => {
      if (!outfit || !character) return;
      void runGearJob({ kind: "equip" }, async () => {
        setApplying(key);
        try {
          const outcome = await applyOutfit({
            outfit,
            characterId: character.id,
            armory,
            refreshArmory,
            manifest,
            queryClient,
          });
          if (outcome) onArmoryChanged();
        } catch {
          toast.error("Apply failed — check your connection and try again");
        } finally {
          setApplying(null);
        }
      });
    },
    [armory, character, manifest, onArmoryChanged, queryClient, refreshArmory],
  );

  const duplicate = useCallback(
    (data: SavedLoadoutData) => {
      const name = uniqueLoadoutName(data.loadout.name, outfitsRef.current.map((o) => o.loadout.name));
      const copy: SavedLoadoutData = { ...data, loadout: { ...data.loadout, id: crypto.randomUUID(), name } };
      void withLoadoutToast("Duplicating outfit", () => createWithPreview(createOutfit, copy), () => "Outfit duplicated");
    },
    [createOutfit, outfitsRef],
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
    setDeleting(null);
    void withLoadoutToast("Deleting outfit", () => remove.mutateAsync(target.id), () => "Outfit deleted");
  };

  // The class's outfits, those built around an exotic first (by exotic, so a legacy and an
  // Armor 3.0 copy sit together), then ones without, then shader-only ones for any class.
  const listed = useMemo(
    () =>
      visible
        .map((outfit) => {
          const draft = sending[outfit.id] ?? savedOutfitDraft(outfit);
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
    [visible, sending, exoticInfo],
  );
  /** Why an outfit of this class can't be applied now, if it can't. */
  const applyBlockedFor = (outfitClass: number) =>
    provisional
      ? "Refreshing your gear from Bungie…"
      : !character
        ? "No character on this account"
        : outfitClass !== ANY_CLASS && character.classType !== outfitClass
          ? `Pick your ${classLabel(outfitClass)} above to apply this outfit`
          : gearBlocked;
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
                applying={applying === outfit.id}
                blocked={blocked}
                onCommit={commit}
                onCopyFromEquipped={copyFromEquippedToSaved}
                onApply={apply}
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
          onConfirm={confirmDelete}
        />
      </div>
    </div>
  );
}
