"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Add01Icon,
  Copy01Icon,
  Delete02Icon,
  Loading03Icon,
  MoreVerticalIcon,
  Share08Icon,
  TShirtIcon,
} from "@hugeicons/core-free-icons";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import { ARMOR_BUCKETS, ARMOR_SLOTS, CLASS_NAMES, SLOT_LABELS, type ArmorSlot } from "@/lib/armory/stats";
import { COSMETIC_KINDS } from "@/lib/armory/cosmetics";
import { characterForClass, mostRecentCharacter } from "@/lib/armory/character-for-class";
import type { Manifest } from "@/lib/manifest/load";
import { toast } from "@/lib/toast";
import { useUnsavedChangesGuard } from "@/lib/navigation/unsaved-changes";
import { applyOutfit } from "@/lib/loadouts/apply-client";
import { loadoutFashion, withSlotFashion, type SlotFashion } from "@/lib/loadouts/fashion";
import { fashionOptionsForSlot } from "@/lib/loadouts/fashion-options";
import {
  fashionFromEquipped,
  importedOutfitDraft,
  outfitChanged,
  outfitData,
  savedOutfitDraft,
  outfitSlotPieces,
  ownedExotics,
  wornExotic,
  type OutfitDraft,
  type OutfitExotic,
} from "@/lib/loadouts/outfits";
import { OutfitExoticPicker } from "@/components/loadouts/outfit-exotic-picker";
import { ArmorSlotGlyph } from "@/components/loadouts/armor-slot-glyph";
import { CharacterEmblemTabs } from "@/components/builder/class-emblem-tabs";
import { copyShareLink } from "@/lib/loadouts/share-client";
import { uniqueLoadoutName } from "@/lib/loadouts/equipped-gear";
import type { SavedLoadout, SavedLoadoutData } from "@/lib/loadouts/types";
import { ANY_CLASS } from "@/lib/inventory/buckets";
import { useLoadoutMutations, useOutfits, withLoadoutToast } from "@/lib/loadouts/use-loadouts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/loadouts/confirm-dialog";
import { FashionCell } from "@/components/loadouts/piece-fashion";
import { OutfitTiles } from "@/components/loadouts/outfit-tiles";
import { UNSAVED_DOT } from "@/components/loadouts/set-card";
import { ArmorThumb } from "@/components/armor-thumb";
import { cn } from "@/lib/utils";

const classLabel = (classType: number) => CLASS_NAMES[classType] ?? "Any class";

/** Something that would throw the draft away, waiting for the player to confirm. */
type Pending = { label: string; go: () => void } | null;

/**
 * The Fashion tab: outfits, which are loadouts with only fashion. The list is on the
 * left, grouped by class; the open outfit is on the right, one row per armor slot with
 * its ornament and shader. Editing is a draft with Save and Discard. Apply puts the
 * outfit on what the chosen character wears now, and never moves any gear.
 */
export function FashionView({
  armory,
  provisional = false,
  manifest,
  onArmoryChanged,
  incoming,
}: {
  armory: Armory;
  provisional?: boolean;
  manifest: Manifest;
  onArmoryChanged: () => void;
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

  const [draftState, setDraft] = useState<OutfitDraft | null>(null);
  // With nothing open, the class's first outfit shows.
  const first = visible[0];
  const draft = useMemo(() => draftState ?? (first ? savedOutfitDraft(first) : null), [draftState, first]);
  const [pending, setPending] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<SavedLoadout | null>(null);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);

  const saved = draft?.id ? outfits.find((o) => o.id === draft.id) : undefined;
  const dirty = draft !== null && outfitChanged(draft, saved);

  /** Run `go` now, or once the player agrees to drop unsaved changes. */
  const guard = useCallback(
    (label: string, go: () => void) => (dirty ? setPending({ label, go }) : go()),
    [dirty],
  );
  const askToLeave = useCallback((go: () => void) => setPending({ label: "leave", go }), []);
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
      setDraft(next);
    };
    if (dirty) setPending({ label: "open the shared outfit", go: openIt });
    else openIt();
  }

  /** Pick a character; another class shows its own outfits (asking first if unsaved). */
  const selectCharacter = (id: string) => {
    const next = armory.characters.find((c) => c.id === id);
    if (!next || next.classType === selectedClass) {
      setCharacterId(id);
      return;
    }
    guard(`switch to your ${classLabel(next.classType)}`, () => {
      setCharacterId(id);
      setDraft(null);
    });
  };

  const classType = draft?.classType ?? selectedClass;

  const fashion = useMemo(() => loadoutFashion(manifest, draft?.modsByBucket), [manifest, draft?.modsByBucket]);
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
  const exotic = exoticInfo(draft?.exoticHash);

  /** New outfit: start from the exotic it's built around (or none). */
  const newOutfit = (picked: OutfitExotic | null) =>
    guard("start a new outfit", () => {
      setDraft({
        loadoutId: crypto.randomUUID(),
        name: picked ? `${picked.name} look` : "New outfit",
        classType: picked?.classType ?? selectedClass,
        ...(picked ? { exoticHash: picked.itemHash } : {}),
      });
    });
  /** Change the exotic: an ornament stored for the old exotic's slot may not fit any more. */
  const setExotic = (picked: OutfitExotic | null) => {
    if (!draft) return;
    const next: OutfitDraft = { ...draft };
    if (picked) next.exoticHash = picked.itemHash;
    else delete next.exoticHash;
    setDraft(next);
  };
  const open = (outfit: SavedLoadout) => {
    if (outfit.id === draft?.id) return;
    guard(`open ${outfit.loadout.name}`, () => setDraft(savedOutfitDraft(outfit)));
  };
  const discard = () => setDraft(saved ? savedOutfitDraft(saved) : first ? savedOutfitDraft(first) : null);
  const setSlot = (slot: ArmorSlot, picks: SlotFashion) =>
    draft && setDraft({ ...draft, modsByBucket: withSlotFashion(draft.modsByBucket, slot, picks) });
  // The shader picker's "Apply to all slots": stays checked between openings.
  const [shaderToAll, setShaderToAll] = useState(false);
  const setAllShaders = (hash: number | undefined) => {
    if (!draft) return;
    let modsByBucket = draft.modsByBucket;
    for (const slot of ARMOR_SLOTS) {
      modsByBucket = withSlotFashion(modsByBucket, slot, { ...fashion[slot], shader: hash });
    }
    setDraft({ ...draft, modsByBucket });
  };
  const copyFromEquipped = () => {
    if (!draft || !character) return;
    const modsByBucket = fashionFromEquipped(armory.pieces, character.id, draft.classType);
    if (!modsByBucket) {
      toast.info("Nothing to copy", "Refresh your gear and try again");
      return;
    }
    // An outfit with no exotic yet is built around the one being worn.
    const worn =
      draft.exoticHash === undefined && draft.classType !== ANY_CLASS
        ? wornExotic(armory.pieces, character.id)
        : undefined;
    setDraft({ ...draft, modsByBucket, ...(worn ? { exoticHash: worn.itemHash } : {}) });
  };

  const data = draft ? outfitData(draft) : null;
  const save = async () => {
    if (!draft || !data) return;
    const sent = draft;
    setSaving(true);
    await withLoadoutToast(
      "Saving outfit",
      () => (sent.id ? update.mutateAsync({ id: sent.id, data }) : create.mutateAsync(data)),
      (row) => {
        // An edit made while it saved stays: only the row's id is taken.
        setDraft((now) => (now === null || now === sent ? savedOutfitDraft(row) : { ...now, id: row.id, base: row }));
        return "Outfit saved";
      },
    );
    setSaving(false);
  };

  const apply = async () => {
    if (!draft || !data || !character) return;
    setApplying(true);
    try {
      const outcome = await applyOutfit({
        outfit: data,
        character,
        armory: armory.pieces,
        fashionUnlocks: armory.fashionUnlocks,
        manifest,
        queryClient,
      });
      if (outcome) onArmoryChanged();
    } catch {
      toast.error("Apply failed — check your connection and try again");
    } finally {
      setApplying(false);
    }
  };

  // Duplicate and Share act on what's on screen, unsaved edits included, so nothing is lost.
  const duplicate = () => {
    if (!data) return;
    const name = uniqueLoadoutName(data.loadout.name, outfits.map((o) => o.loadout.name));
    const copy: SavedLoadoutData = { ...data, loadout: { ...data.loadout, id: crypto.randomUUID(), name } };
    void withLoadoutToast("Duplicating outfit", () => create.mutateAsync(copy), (row) => {
      setDraft(savedOutfitDraft(row));
      return "Outfit duplicated";
    });
  };
  const share = () => {
    if (!data) return;
    copyShareLink(window.location.origin, data).then(
      (longBecause) =>
        toast.success(
          "Share link copied",
          longBecause ? `${longBecause}, so this one is long` : "Anyone with the link can import a copy",
        ),
      () => toast.error("Couldn't copy to clipboard"),
    );
  };
  const confirmDelete = () => {
    const target = deleting;
    if (!target) return;
    void withLoadoutToast("Deleting outfit", () => remove.mutateAsync(target.id), () => {
      setDeleting(null);
      setDraft(null);
      return "Outfit deleted";
    });
  };

  // The class's outfits by the exotic each is built around; then none, then any class.
  // Grouped by the exotic's name, so a legacy and an Armor 3.0 copy are one group.
  const ANY = "\u0000any";
  const NONE = "\u0000none";
  const groupKey = (o: SavedLoadout) =>
    o.loadout.classType === ANY_CLASS
      ? ANY
      : o.loadout.parameters.exoticArmorHash
        ? (exoticInfo(o.loadout.parameters.exoticArmorHash)?.name ?? NONE)
        : NONE;
  const rank = (key: string) => (key === ANY ? 2 : key === NONE ? 1 : 0);
  const groups = [...new Set(visible.map(groupKey))]
    .map((key) => {
      const items = visible.filter((o) => groupKey(o) === key);
      const exotic = rank(key) === 0 ? exoticInfo(items[0].loadout.parameters.exoticArmorHash) : undefined;
      const label = key === ANY ? "Any class (shaders only)" : key === NONE ? "No exotic" : key;
      return { key, exotic, label, items };
    })
    .sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label));
  const applyBlocked = provisional
    ? "Refreshing your gear from Bungie…"
    : !character
      ? "No character on this account"
      : classType !== ANY_CLASS && character.classType !== classType
        ? `Pick your ${classLabel(classType)} above to apply this outfit`
        : !data
          ? "Pick at least one ornament or shader"
          : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="max-w-2xl shrink-0">
        <CharacterEmblemTabs characters={armory.characters} value={character?.id ?? ""} onChange={selectCharacter} />
      </div>
      <div className="d2-scroll -m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1 lg:flex-row lg:overflow-hidden">
        <nav
          aria-label="Outfits"
          className="d2-scroll flex w-full max-w-[22rem] shrink-0 flex-col gap-3 lg:-m-1 lg:w-[22rem] lg:overflow-y-auto lg:overscroll-contain lg:p-1"
        >
          <OutfitExoticPicker
            exotics={exotics}
            classType={selectedClass}
            onPick={newOutfit}
            trigger={
              <Button variant="outline" className="w-full gap-1.5">
                <HugeiconsIcon icon={Add01Icon} aria-hidden />
                New outfit
              </Button>
            }
          />
          {loadouts.isLoading && <p className="text-muted-foreground px-1 text-sm">Loading outfits…</p>}
          {loadouts.isError && (
            <p className="text-destructive px-1 text-sm">
              {loadouts.error.notConfigured
                ? "Loadout storage isn't configured — set DATABASE_URL"
                : `Couldn't load your outfits: ${loadouts.error.message}`}
            </p>
          )}
          {!loadouts.isLoading && !loadouts.isError && visible.length === 0 && (
            <p className="text-muted-foreground px-1 text-sm">
              No outfits yet. Start one from an exotic, then pick an ornament and a shader for each armor slot. Apply
              puts them on whatever you wear.
            </p>
          )}
          {groups.map((sub) => (
            <section key={sub.key} aria-label={sub.label} className="flex flex-col gap-2">
              <h3 className="mt-2 flex h-6 min-w-0 items-center gap-2 px-1">
                {sub.exotic && <ArmorThumb icon={sub.exotic.icon} size={24} />}
                <span className={cn("d2-label truncate", sub.exotic && "text-exotic")}>{sub.label}</span>
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">{sub.items.length}</span>
              </h3>
              {sub.items.map((outfit) => {
                const selected = outfit.id === draft?.id;
                return (
                  // The In-game tab's set card: a framed card, clickable all over.
                  <div
                    key={outfit.id}
                    className={cn(
                      "d2-card-frame group/outfit relative flex shrink-0 flex-col gap-2 p-1.5 transition-[background-color,outline-offset]",
                      "has-[button:focus-visible]:ring-outline-strong has-[button:focus-visible]:ring-1",
                      selected
                        ? "bg-foreground/8"
                        : "d2-hover-ring hover:bg-[color-mix(in_srgb,var(--foreground)_5%,var(--lifted))]",
                    )}
                  >
                    <div className="flex h-8 min-w-0 items-center gap-2 px-2 text-sm">
                      <button
                        type="button"
                        aria-current={selected || undefined}
                        onClick={() => open(outfit)}
                        className={cn(
                          "min-w-0 cursor-pointer text-left outline-none transition-colors after:absolute after:inset-0",
                          selected ? "text-foreground" : "text-muted-foreground group-hover/outfit:text-foreground",
                        )}
                      >
                        <span className="block truncate">{outfit.loadout.name}</span>
                      </button>
                      {selected && dirty && <span className="ml-auto">{UNSAVED_DOT}</span>}
                    </div>
                    <div className="px-2 pb-1.5">
                      <OutfitTiles outfit={outfit} manifest={manifest} />
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </nav>

        <div className="d2-scroll flex min-w-0 flex-1 flex-col gap-3 lg:-m-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:p-1">
          {draft && (
            <article aria-label={draft.name.trim() || "Outfit"} className="d2-corner-well flex flex-col gap-4 p-3">
              <div className="flex flex-wrap items-center gap-2">
                {draft.classType !== ANY_CLASS && (
                  <OutfitExoticPicker
                    exotics={exotics}
                    classType={draft.classType}
                    current={draft.exoticHash}
                    onPick={setExotic}
                    trigger={
                      <button
                        type="button"
                        aria-label={exotic ? `Built around ${exotic.name}. Change exotic` : "Choose an exotic"}
                        className="d2-hover-ring hover:bg-foreground/6 flex min-w-0 cursor-pointer items-center gap-2 p-1 pr-2 text-left outline-none transition-[background-color,outline-offset]"
                      >
                        <ArmorThumb icon={exotic?.icon} size={40} />
                        <span className="flex min-w-0 flex-col">
                          <span className="d2-label text-[10px] leading-4">Exotic</span>
                          <span className={cn("truncate text-sm", exotic ? "text-exotic" : "text-muted-foreground")}>
                            {exotic?.name ?? "Choose an exotic"}
                          </span>
                        </span>
                      </button>
                    }
                  />
                )}
                <Input
                  aria-label="Outfit name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="h-9 min-w-40 flex-1 bg-transparent text-sm sm:max-w-80 dark:bg-transparent"
                />
                {draft.classType === ANY_CLASS && (
                  <span className="text-muted-foreground text-xs">Any class (shaders only)</span>
                )}
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {dirty && (
                    <>
                      <Button variant="outline" onClick={discard} disabled={saving}>
                        Discard
                      </Button>
                      <Button variant="default" onClick={() => void save()} disabled={saving || !data}>
                        {saving && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
                        Save
                      </Button>
                    </>
                  )}
                  <Button
                    variant="emphatic"
                    onClick={() => void apply()}
                    disabled={applying || applyBlocked !== undefined}
                    title={applyBlocked}
                  >
                    {applying && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
                    Apply
                  </Button>
                  <Button variant="outline" className="gap-1.5" onClick={copyFromEquipped} disabled={!character}>
                    <HugeiconsIcon icon={TShirtIcon} aria-hidden />
                    Copy from equipped
                  </Button>
                  {saved && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button size="icon" variant="dashed" />}
                        aria-label={`Actions for ${saved.loadout.name}`}
                      >
                        <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} className="size-4" aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem onClick={share}>
                          <HugeiconsIcon icon={Share08Icon} aria-hidden />
                          Share
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={duplicate}>
                          <HugeiconsIcon icon={Copy01Icon} aria-hidden />
                          Duplicate
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => setDeleting(saved)}>
                          <HugeiconsIcon icon={Delete02Icon} aria-hidden />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {ARMOR_SLOTS.map((slot) => {
                  // An any-class outfit is shaders only, but one imported with an ornament
                  // still shows it, so it can be seen and removed.
                  const kinds = COSMETIC_KINDS.filter(
                    (k) => k === "shader" || classType !== ANY_CLASS || fashion[slot]?.ornament !== undefined,
                  );
                  // The outfit stands on its own: the exotic's slot shows the exotic, every other
                  // slot a legendary piece. What the character wears now only matters to Copy
                  // from equipped and Apply.
                  const exoticHere = exotic?.slot === slot ? exotic : undefined;
                  return (
                    <section
                      key={slot}
                      aria-label={SLOT_LABELS[slot]}
                      className="flex min-w-0 flex-wrap items-center gap-3"
                    >
                      <div className="flex w-56 min-w-0 items-center gap-2.5">
                        {exoticHere ? (
                          <ArmorThumb icon={exoticHere.icon} size={48} />
                        ) : (
                          <span
                            className="d2-brackets text-muted-foreground flex size-12 shrink-0 items-center justify-center bg-black/20"
                            aria-hidden
                          >
                            <ArmorSlotGlyph slot={slot} classType={classType} className="size-7" />
                          </span>
                        )}
                        <span className="flex min-w-0 flex-col">
                          <span className="d2-label text-[10px] leading-4">{SLOT_LABELS[slot]}</span>
                          {exoticHere ? (
                            <span className="text-exotic truncate text-xs" title={exoticHere.name}>
                              {exoticHere.name}
                            </span>
                          ) : (
                            <span className="text-muted-foreground truncate text-xs">
                              {classType === ANY_CLASS ? "Any piece" : "Legendary"}
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="flex gap-1">
                        {kinds.map((kind) => (
                          <FashionCell
                            key={kind}
                            kind={kind}
                            targetName={`${classLabel(classType)} ${SLOT_LABELS[slot]}`}
                            getOptions={() =>
                              fashionOptionsForSlot(
                                manifest,
                                outfitSlotPieces(armory.pieces, slot, exotic),
                                classType,
                                slot,
                                armory.fashionUnlocks,
                              )
                            }
                            manifest={manifest}
                            unlocks={armory.fashionUnlocks}
                            pick={fashion[slot]?.[kind]}
                            worn={undefined}
                            onPick={(hash) => setSlot(slot, { ...fashion[slot], [kind]: hash })}
                            pickAll={
                              kind === "shader"
                                ? { checked: shaderToAll, onCheckedChange: setShaderToAll, onPick: setAllShaders }
                                : undefined
                            }
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
              <p className="text-muted-foreground text-xs">
                A slot left empty isn&apos;t changed by Apply. Apply never swaps armor: it dresses what your character
                wears, and the exotic&apos;s ornament goes on whichever exotic you wear in that slot.
              </p>
            </article>
          )}
        </div>

        <ConfirmDialog
          open={pending !== null}
          onOpenChange={(o) => !o && setPending(null)}
          title="Discard unsaved changes?"
          description={`Your changes to ${draft?.name.trim() || "this outfit"} haven't been saved. Discard them to ${pending?.label ?? "continue"}?`}
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onConfirm={() => {
            const go = pending?.go;
            setPending(null);
            // Dropped now, so leaving doesn't ask again; whatever `go` opens replaces it.
            setDraft(saved ? savedOutfitDraft(saved) : null);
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
