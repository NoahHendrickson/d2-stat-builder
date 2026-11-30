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
  PencilEdit02Icon,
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
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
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
import { ArmorThumb } from "@/components/armor-thumb";
import { cn } from "@/lib/utils";

const classLabel = (classType: number) => CLASS_NAMES[classType] ?? "Any class";

/** Something that would throw the draft away, waiting for the player to confirm. */
type Pending = { label: string; go: () => void } | null;

/**
 * The Fashion tab: outfits, which are loadouts with only fashion. The class's outfits are
 * a grid of cards, each with Apply and a menu (Edit, Share, Duplicate, Delete). Edit (or
 * New outfit) opens the outfit in a bottom drawer, a column per armor slot with its ornament and shader. Editing is a draft with Save and Discard. Apply puts the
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
  // The outfit open in the drawer; null when the drawer is closed.
  const draft = draftState;
  const [pending, setPending] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<SavedLoadout | null>(null);
  const [saving, setSaving] = useState(false);
  // What's being applied: an outfit's id, or "draft" for the drawer's.
  const [applying, setApplying] = useState<string | null>(null);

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
  /** Escape closes the drawer, asking first if unsaved; Cancel is a choice to drop them. */
  const close = () => guard("close it", () => setDraft(null));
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
        // Saved, the drawer closes. An edit made while it saved stays open, taking the row's id.
        setDraft((now) => (now === null || now === sent ? null : { ...now, id: row.id, base: row }));
        return "Outfit saved";
      },
    );
    setSaving(false);
  };

  const apply = async (outfit: SavedLoadoutData | null, key: string) => {
    if (!outfit || !character) return;
    setApplying(key);
    try {
      const outcome = await applyOutfit({
        outfit,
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
      setApplying(null);
    }
  };

  // Duplicate and Share act on a card's saved outfit.
  const duplicate = (data: SavedLoadoutData) => {
    const name = uniqueLoadoutName(data.loadout.name, outfits.map((o) => o.loadout.name));
    const copy: SavedLoadoutData = { ...data, loadout: { ...data.loadout, id: crypto.randomUUID(), name } };
    void withLoadoutToast("Duplicating outfit", () => create.mutateAsync(copy), () => "Outfit duplicated");
  };
  const share = (data: SavedLoadoutData) => {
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
      // Deleted while open in the drawer: the drawer closes.
      setDraft((now) => (now?.id === target.id ? null : now));
      return "Outfit deleted";
    });
  };

  // The class's outfits, those built around an exotic first (by exotic, so a legacy and an
  // Armor 3.0 copy sit together), then ones without, then shader-only ones for any class.
  const listed = visible
    .map((outfit) => ({ outfit, exotic: exoticInfo(outfit.loadout.parameters.exoticArmorHash) }))
    .sort((a, b) => {
      const rank = (x: typeof a) => (x.outfit.loadout.classType === ANY_CLASS ? 2 : x.exotic ? 0 : 1);
      return (
        rank(a) - rank(b) ||
        (a.exotic?.name ?? "").localeCompare(b.exotic?.name ?? "") ||
        a.outfit.loadout.name.localeCompare(b.outfit.loadout.name)
      );
    });
  /** Why an outfit of this class can't be applied now, if it can't. */
  const applyBlockedFor = (outfitClass: number, hasPicks: boolean) =>
    provisional
      ? "Refreshing your gear from Bungie…"
      : !character
        ? "No character on this account"
        : outfitClass !== ANY_CLASS && character.classType !== outfitClass
          ? `Pick your ${classLabel(outfitClass)} above to apply this outfit`
          : !hasPicks
            ? "Pick at least one ornament or shader"
            : undefined;
  const applyBlocked = applyBlockedFor(classType, data !== null);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="max-w-2xl shrink-0">
        <CharacterEmblemTabs characters={armory.characters} value={character?.id ?? ""} onChange={selectCharacter} />
      </div>
      {/* With the drawer open, the grid scrolls far enough to bring its last cards above it. */}
      <div
        className={cn(
          "d2-scroll -m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1",
          draft && "pb-72",
        )}
      >
        {/* The editor: a bottom drawer over the content column, like the Conflux tab's. Non-modal,
            so the cards stay usable; Escape or Cancel closes it. */}
        <Drawer
          open={draft !== null}
          onOpenChange={(o) => !o && close()}
          swipeDirection="down"
          modal={false}
          disablePointerDismissal
        >
          <DrawerContent
            aria-label={draft?.name.trim() || "Outfit"}
            className="d2-sidebar d2-line bg-glass rounded-none border border-transparent border-l-0! shadow-none data-[swipe-axis=y]:[--drawer-content-max-height:min(80dvh,60rem)] [--bleed:0px] [--drawer-bleed-background:var(--glass)]"
            style={{ left: "var(--app-sidebar-width, 0px)" }}
          >
            {draft && (
              <article
                aria-label={draft.name.trim() || "Outfit"}
                className="d2-scroll flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
              >
                <DrawerTitle className="sr-only">{draft.name.trim() || "Outfit"}</DrawerTitle>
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
                            <span className={cn("truncate text-sm", !exotic && "text-muted-foreground")}>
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
                    <Button variant="outline" className="gap-1.5" onClick={copyFromEquipped} disabled={!character}>
                      <HugeiconsIcon icon={TShirtIcon} aria-hidden />
                      Copy from equipped
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => void apply(data, "draft")}
                      disabled={applying !== null || applyBlocked !== undefined}
                      title={applyBlocked}
                    >
                      {applying === "draft" && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
                      Apply
                    </Button>
                    <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>
                      Cancel
                    </Button>
                    {/* Save is the one loud button, always last. */}
                    <Button variant="emphatic" onClick={() => void save()} disabled={saving || !dirty || !data}>
                      {saving && <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />}
                      Save
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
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
                        className="flex min-w-0 flex-col gap-2"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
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
                              <span className="truncate text-xs" title={exoticHere.name}>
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
          </DrawerContent>
        </Drawer>
        <nav
          aria-label="Outfits"
          className="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(15.5rem,1fr))] gap-3"
        >
          <OutfitExoticPicker
            exotics={exotics}
            classType={selectedClass}
            onPick={newOutfit}
            trigger={
              <button
                type="button"
                className="d2-brackets d2-hover-ring text-muted-foreground hover:text-foreground hover:bg-foreground/6 data-[popup-open]:bg-foreground/6 flex min-h-36 cursor-pointer flex-col items-center justify-center gap-1.5 bg-black/10 text-sm outline-none transition-[color,background-color,outline-offset] focus-visible:ring-1 focus-visible:ring-outline-strong"
              >
                <HugeiconsIcon icon={Add01Icon} aria-hidden />
                New outfit
              </button>
            }
          />
          {loadouts.isLoading && <p className="text-muted-foreground col-span-full px-1 text-sm">Loading outfits…</p>}
          {loadouts.isError && (
            <p className="text-destructive col-span-full px-1 text-sm">
              {loadouts.error.notConfigured
                ? "Loadout storage isn't configured — set DATABASE_URL"
                : `Couldn't load your outfits: ${loadouts.error.message}`}
            </p>
          )}
          {!loadouts.isLoading && !loadouts.isError && visible.length === 0 && (
            <p className="text-muted-foreground col-span-full px-1 text-sm">
              No outfits yet. Start one from an exotic, then pick an ornament and a shader for each armor slot. Apply
              puts them on whatever you wear.
            </p>
          )}
          {listed.map(({ outfit, exotic: built }) => {
            const selected = outfit.id === draft?.id;
            const blocked = applyBlockedFor(outfit.loadout.classType, true);
            const cardData = outfitData(savedOutfitDraft(outfit));
            return (
              // A framed card like the In-game tab's; the one open in the drawer is lit.
              <div
                key={outfit.id}
                role="group"
                aria-label={outfit.loadout.name}
                className={cn(
                  "d2-card-frame flex min-w-0 flex-col gap-2 p-1.5 transition-[background-color]",
                  selected && "bg-foreground/8",
                )}
              >
                <div className="flex min-h-8 min-w-0 items-center gap-2 px-2 pt-1 text-sm">
                  {built && <ArmorThumb icon={built.icon} alt={built.name} size={32} />}
                  <span className="truncate">{outfit.loadout.name}</span>
                </div>
                <div className="px-2">
                  <OutfitTiles outfit={outfit} manifest={manifest} />
                </div>
                <div className="mt-auto flex gap-1.5 px-2 pt-1 pb-1.5">
                  <Button
                    variant="emphatic"
                    className="flex-1"
                    aria-label={`Apply ${outfit.loadout.name}`}
                    onClick={() => void apply(cardData, outfit.id)}
                    disabled={applying !== null || blocked !== undefined}
                    title={blocked}
                  >
                    {applying === outfit.id && (
                      <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
                    )}
                    Apply
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button size="icon" variant="dashed" />}
                      aria-label={`Actions for ${outfit.loadout.name}`}
                    >
                      <HugeiconsIcon icon={MoreVerticalIcon} strokeWidth={2} className="size-4" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem onClick={() => open(outfit)}>
                        <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden />
                        Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => cardData && share(cardData)}>
                        <HugeiconsIcon icon={Share08Icon} aria-hidden />
                        Share
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => cardData && duplicate(cardData)}>
                        <HugeiconsIcon icon={Copy01Icon} aria-hidden />
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(outfit)}>
                        <HugeiconsIcon icon={Delete02Icon} aria-hidden />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </nav>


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
