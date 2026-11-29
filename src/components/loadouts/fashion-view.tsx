"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Add01Icon,
  ArrowDown01Icon,
  Copy01Icon,
  Delete02Icon,
  Loading03Icon,
  MoreVerticalIcon,
  Share08Icon,
  TShirtIcon,
} from "@hugeicons/core-free-icons";
import type { Armory, ArmoryCharacter } from "@/lib/armory/fetch";
import type { ArmorPiece } from "@/lib/armory/normalize";
import { ARMOR_SLOTS, CLASS_NAMES, SLOT_LABELS, type ArmorSlot } from "@/lib/armory/stats";
import { COSMETIC_KINDS } from "@/lib/armory/cosmetics";
import { characterForClass, mostRecentCharacter } from "@/lib/armory/character-for-class";
import type { Manifest } from "@/lib/manifest/load";
import { toast } from "@/lib/toast";
import { useUnsavedChangesGuard } from "@/lib/navigation/unsaved-changes";
import { applySavedLoadout } from "@/lib/loadouts/apply-client";
import { isFashionOnly, loadoutFashion, shadersOnly, withSlotFashion, type SlotFashion } from "@/lib/loadouts/fashion";
import { fashionOptionsForSlot } from "@/lib/loadouts/fashion-options";
import {
  fashionFromEquipped,
  importedOutfitDraft,
  outfitChanged,
  outfitData,
  outfitDraft,
  withOutfitClass,
  type OutfitDraft,
} from "@/lib/loadouts/outfits";
import { resolveLoadout } from "@/lib/loadouts/resolve";
import { copyShareLink } from "@/lib/loadouts/share-client";
import { uniqueLoadoutName } from "@/lib/loadouts/equipped-gear";
import { transientLoadout, type SavedLoadout, type SavedLoadoutData } from "@/lib/loadouts/types";
import { useLoadoutMutations, useLoadouts, withLoadoutToast } from "@/lib/loadouts/use-loadouts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/loadouts/confirm-dialog";
import { FashionCell } from "@/components/loadouts/piece-fashion";
import { OutfitIcons } from "@/components/loadouts/choose-outfit";
import { ArmorThumb } from "@/components/armor-thumb";
import { cn } from "@/lib/utils";

const ANY_CLASS = 3;
const classLabel = (classType: number) => CLASS_NAMES[classType] ?? "Any class";
/** List order: Titan, Hunter, Warlock, then outfits for any class. */
const CLASS_ORDER = [0, 1, 2, ANY_CLASS];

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
  const loadouts = useLoadouts();
  const { create, update, remove } = useLoadoutMutations();
  const outfits = useMemo(
    () =>
      (loadouts.data ?? [])
        .filter((l) => isFashionOnly(l.loadout))
        .sort((a, b) => a.loadout.name.localeCompare(b.loadout.name)),
    [loadouts.data],
  );

  const [draftState, setDraft] = useState<OutfitDraft | null>(null);
  // With nothing open, the first outfit shows.
  const first = outfits[0];
  const draft = useMemo(() => draftState ?? (first ? outfitDraft(first) : null), [draftState, first]);
  const [pending, setPending] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<SavedLoadout | null>(null);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [characterId, setCharacterId] = useState<string | null>(null);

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
    if (dirty) setPending({ label: "open the shared outfit", go: () => setDraft(next) });
    else setDraft(next);
  }

  const classType = draft?.classType ?? ANY_CLASS;
  const characters = useMemo(
    () =>
      armory.characters
        .filter((c) => classType === ANY_CLASS || c.classType === classType)
        .sort((a, b) => b.dateLastPlayed.localeCompare(a.dateLastPlayed)),
    [armory.characters, classType],
  );
  const character: ArmoryCharacter | undefined =
    characters.find((c) => c.id === characterId) ??
    (classType === ANY_CLASS ? mostRecentCharacter(characters) : characterForClass(characters, classType));

  const worn = useMemo(() => {
    const out: Partial<Record<ArmorSlot, ArmorPiece>> = {};
    for (const p of armory.pieces) {
      if (p.location === "equipped" && p.characterId === character?.id) out[p.slot] = p;
    }
    return out;
  }, [armory.pieces, character?.id]);
  const fashion = useMemo(() => loadoutFashion(manifest, draft?.modsByBucket), [manifest, draft?.modsByBucket]);

  const newOutfit = () =>
    guard("start a new outfit", () => {
      const recent = mostRecentCharacter(armory.characters);
      setDraft({ loadoutId: crypto.randomUUID(), name: "New outfit", classType: recent?.classType ?? ANY_CLASS });
    });
  const open = (outfit: SavedLoadout) => {
    if (outfit.id === draft?.id) return;
    guard(`open ${outfit.loadout.name}`, () => setDraft(outfitDraft(outfit)));
  };
  const discard = () => setDraft(saved ? outfitDraft(saved) : first ? outfitDraft(first) : null);
  const setSlot = (slot: ArmorSlot, picks: SlotFashion) =>
    draft && setDraft({ ...draft, modsByBucket: withSlotFashion(draft.modsByBucket, slot, picks) });
  const copyFromEquipped = () => {
    if (!draft || !character) return;
    const modsByBucket = fashionFromEquipped(armory.pieces, character.id, draft.classType);
    if (!modsByBucket) {
      toast.info("Nothing to copy", "Refresh your gear and try again");
      return;
    }
    setDraft({ ...draft, modsByBucket });
  };

  const data = draft ? outfitData(draft) : null;
  const save = async () => {
    if (!draft || !data) return;
    setSaving(true);
    await withLoadoutToast(
      "Saving outfit",
      () => (draft.id ? update.mutateAsync({ id: draft.id, data }) : create.mutateAsync(data)),
      (row) => {
        setDraft(outfitDraft(row));
        return "Outfit saved";
      },
    );
    setSaving(false);
  };

  const apply = async () => {
    if (!draft || !data || !character) return;
    setApplying(true);
    try {
      const outfit = transientLoadout(draft.id ?? draft.loadoutId, data);
      const outcome = await applySavedLoadout({
        saved: outfit,
        resolved: resolveLoadout(outfit.loadout, new Map(), manifest),
        character,
        armory: armory.pieces,
        weapons: armory.weapons,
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

  const duplicate = () => {
    if (!saved) return;
    const name = uniqueLoadoutName(saved.loadout.name, outfits.map((o) => o.loadout.name));
    const copy: SavedLoadoutData = { ...saved, loadout: { ...saved.loadout, id: crypto.randomUUID(), name } };
    void withLoadoutToast("Duplicating outfit", () => create.mutateAsync(copy), (row) => {
      setDraft(outfitDraft(row));
      return "Outfit duplicated";
    });
  };
  const share = () => {
    if (!saved) return;
    copyShareLink(window.location.origin, saved).then(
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

  const byClass = CLASS_ORDER.map((c) => ({
    classType: c,
    items: outfits.filter((o) => o.loadout.classType === c),
  })).filter((g) => g.items.length > 0);
  const applyBlocked = provisional
    ? "Refreshing your gear from Bungie…"
    : !character
      ? `No ${classLabel(classType)} on this account`
      : !data
        ? "Pick at least one ornament or shader"
        : undefined;

  return (
    <div className="d2-scroll -m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1 lg:flex-row lg:overflow-hidden">
      <nav
        aria-label="Outfits"
        className="d2-scroll flex w-full max-w-[22rem] shrink-0 flex-col gap-3 lg:-m-1 lg:w-[22rem] lg:overflow-y-auto lg:overscroll-contain lg:p-1"
      >
        <Button variant="outline" className="w-full gap-1.5" onClick={newOutfit}>
          <HugeiconsIcon icon={Add01Icon} aria-hidden />
          New outfit
        </Button>
        {loadouts.isLoading && <p className="text-muted-foreground px-1 text-sm">Loading outfits…</p>}
        {!loadouts.isLoading && outfits.length === 0 && (
          <p className="text-muted-foreground px-1 text-sm">
            No outfits yet. An outfit keeps an ornament and a shader for each armor slot, and puts them on whatever
            you wear.
          </p>
        )}
        {byClass.map((group) => (
          <section key={group.classType} aria-label={classLabel(group.classType)} className="flex flex-col gap-1">
            <h2 className="d2-label px-1">{classLabel(group.classType)}</h2>
            {group.items.map((outfit) => {
              const selected = outfit.id === draft?.id;
              return (
                <button
                  key={outfit.id}
                  type="button"
                  aria-current={selected || undefined}
                  onClick={() => open(outfit)}
                  className={cn(
                    "d2-hover-ring flex min-w-0 cursor-pointer flex-col gap-1 p-2 text-left outline-none transition-[background-color,outline-offset]",
                    selected ? "bg-foreground/8" : "hover:bg-foreground/6 focus-visible:bg-foreground/6",
                  )}
                >
                  <span className="truncate text-sm">{outfit.loadout.name}</span>
                  <OutfitIcons outfit={outfit} manifest={manifest} />
                </button>
              );
            })}
          </section>
        ))}
      </nav>

      <div className="d2-scroll flex min-w-0 flex-1 flex-col gap-3 lg:-m-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:p-1">
        {draft && (
          <article aria-label={draft.name.trim() || "Outfit"} className="d2-corner-well flex flex-col gap-4 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Outfit name"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="h-9 min-w-40 flex-1 bg-transparent text-sm sm:max-w-80 dark:bg-transparent"
              />
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="outline" className="gap-1.5" />}
                  aria-label={`Outfit class: ${classLabel(draft.classType)}`}
                >
                  {classLabel(draft.classType)}
                  <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuRadioGroup
                    value={String(draft.classType)}
                    onValueChange={(v) =>
                      setDraft(withOutfitClass(draft, Number(v), (m) => shadersOnly(manifest, m)))
                    }
                  >
                    {CLASS_ORDER.map((c) => (
                      <DropdownMenuRadioItem key={c} value={String(c)}>
                        {c === ANY_CLASS ? "Any class (shaders only)" : classLabel(c)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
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
                {characters.length > 1 && character && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button variant="outline" className="gap-1.5" />}
                      aria-label={`Apply to: ${CLASS_NAMES[character.classType] ?? "Guardian"} ${character.light}`}
                    >
                      {CLASS_NAMES[character.classType]} {character.light}
                      <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuRadioGroup value={character.id} onValueChange={(v) => setCharacterId(String(v))}>
                        {characters.map((c) => (
                          <DropdownMenuRadioItem key={c.id} value={c.id}>
                            {CLASS_NAMES[c.classType]} {c.light}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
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
                const piece = worn[slot];
                const kinds = COSMETIC_KINDS.filter((k) => k === "shader" || classType !== ANY_CLASS);
                return (
                  <section
                    key={slot}
                    aria-label={SLOT_LABELS[slot]}
                    className="flex min-w-0 flex-wrap items-center gap-3"
                  >
                    <div className="flex w-56 min-w-0 items-center gap-2.5">
                      <ArmorThumb icon={piece?.icon} watermark={piece?.watermark} size={48} />
                      <span className="flex min-w-0 flex-col">
                        <span className="d2-label text-[10px] leading-4">{SLOT_LABELS[slot]}</span>
                        <span className="text-muted-foreground truncate text-xs" title={piece?.name}>
                          {piece ? `Wearing ${piece.name}` : "Nothing equipped"}
                        </span>
                      </span>
                    </div>
                    <div className="flex gap-1">
                      {kinds.map((kind) => (
                        <FashionCell
                          key={kind}
                          kind={kind}
                          targetName={`${classLabel(classType)} ${SLOT_LABELS[slot]}`}
                          getOptions={() =>
                            fashionOptionsForSlot(manifest, armory.pieces, classType, slot, armory.fashionUnlocks)
                          }
                          manifest={manifest}
                          unlocks={armory.fashionUnlocks}
                          pick={fashion[slot]?.[kind]}
                          worn={piece?.cosmeticSockets?.[kind]?.plugHash}
                          onPick={(hash) => setSlot(slot, { ...fashion[slot], [kind]: hash })}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
            <p className="text-muted-foreground text-xs">
              A slot left as what&apos;s worn isn&apos;t changed by Apply. Exotic ornaments go on exotic pieces only.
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
          setDraft(saved ? outfitDraft(saved) : null);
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
  );
}
