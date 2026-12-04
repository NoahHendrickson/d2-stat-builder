"use client";

import { memo, useDeferredValue, useMemo, useState } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { Manifest } from "@/lib/manifest/load";
import { COSMETIC_KINDS, DEFAULT_COSMETIC_HASH, type CosmeticKind } from "@/lib/armory/cosmetics";
import type { ArmorSlot } from "@/lib/armory/stats";
import type { SlotFashion } from "@/lib/loadouts/fashion";
import {
  fashionOptionFor,
  fashionOptionsForPiece,
  type FashionOption,
  type FashionOptions,
} from "@/lib/loadouts/fashion-options";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { compileShaderQuery, shaderMatchesCompiled } from "@/lib/loadouts/shader-colors";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipContent, TooltipLabel, TooltipTrigger } from "@/components/ui/tooltip";
import { PlugTooltip } from "@/components/loadouts/plug-tooltip";
import { ItemIcon } from "@/components/loadouts/item-icon";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<CosmeticKind, string> = { ornament: "Ornament", shader: "Shader" };
/** What the Default cell does, in the picker's words. */
const DEFAULT_HINT: Record<CosmeticKind, string> = {
  ornament: "Removes the ornament: the piece's own look",
  shader: "Removes the shader",
};

/** The 56px cell look the mod grid uses (the picker's options). */
const CELL_CLASS =
  "relative flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-none border p-1 outline-none transition-[opacity,border-color,background-color,box-shadow,outline-offset] focus-visible:d2-tile-selected";
/** The same look at 40px, for the two cells in a piece's header. */
const SLOT_CLASS =
  "relative flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-none border p-0.5 outline-none transition-[opacity,border-color,background-color,box-shadow,outline-offset] focus-visible:d2-tile-selected";
// A pick has the in-game item frame: one quiet edge, no glow (a bright ring on every pick
// was too loud in a grid of them).
const CELL_PICKED = "border-white/24 bg-black/25";
const CELL_IDLE =
  "d2-hover-ring border-foreground/25 hover:border-foreground/70 hover:bg-foreground/6 focus-visible:bg-foreground/6";

export interface PieceFashionProps {
  piece: ArmorPiece;
  manifest: Manifest;
  /** Armory.fashionUnlocks; undefined while unknown (the picker then offers only Default). */
  unlocks: ReadonlySet<number> | undefined;
  /** What the loadout stores for this piece; undefined means "leave it alone". */
  ornament: number | undefined;
  shader: number | undefined;
  onChange: (slot: ArmorSlot, next: SlotFashion) => void;
}

/**
 * A piece's ornament and shader in the loadout editor. A cell with nothing stored shows
 * what the piece wears now ("Wearing now"): apply leaves it alone. A picked cell is part
 * of the loadout, with a note when the piece wears something else now.
 */
export const PieceFashion = memo(function PieceFashion({
  piece,
  manifest,
  unlocks,
  ornament,
  shader,
  onChange,
}: PieceFashionProps) {
  const picks: SlotFashion = { ornament, shader };
  const sockets = piece.cosmeticSockets;
  if (!sockets) return null;
  const kinds = COSMETIC_KINDS.filter((k) => sockets[k]);
  if (kinds.length === 0) return null;
  return (
    // Two small cells in the top right of the piece's header.
    <section aria-label={`Fashion on ${piece.name}`} className="ml-auto flex shrink-0 gap-1 self-start">
      {kinds.map((kind) => (
          <FashionCell
            key={kind}
            kind={kind}
            targetName={piece.name}
            getOptions={() => fashionOptionsForPiece(manifest, piece, unlocks)}
            manifest={manifest}
            unlocks={unlocks}
            pick={picks[kind]}
            worn={sockets[kind]?.plugHash}
            onPick={(hash) => onChange(piece.slot, { ...picks, [kind]: hash })}
          />
        ))}
    </section>
  );
});

/**
 * One ornament or shader cell, 56px like a mod cell, opening the picker. Shared by the
 * loadout editor (a piece) and the Fashion tab (a class and slot).
 */
export function FashionCell({
  kind,
  targetName,
  getOptions,
  manifest,
  unlocks,
  pick,
  worn,
  onPick,
  pickAll,
}: {
  kind: CosmeticKind;
  /** What the cell dresses, for its name: the piece, or the slot. */
  targetName: string;
  /** What the picker offers; called when it opens. */
  getOptions: () => FashionOptions;
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
  pick: number | undefined;
  /** What the piece wears now, shown while nothing is picked. */
  worn: number | undefined;
  /** undefined: back to "Wearing now" (nothing stored). */
  onPick: (hash: number | undefined) => void;
  /**
   * An "Apply to all slots" checkbox at the top of the picker (the Fashion tab's shaders):
   * while it's checked, a pick goes to every slot through `onPick` here instead.
   */
  pickAll?: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    onPick: (hash: number | undefined) => void;
  };
}) {
  const [open, setOpen] = useState(false);
  // Nothing picked and nothing worn (an outfit's empty slot): the game's own empty-socket
  // art (the Default Ornament or Default Shader icon), faint.
  const empty = pick === undefined && worn === undefined;
  const shown = fashionOptionFor(manifest, pick ?? worn ?? DEFAULT_COSMETIC_HASH[kind]);
  const wornOption = worn !== undefined ? fashionOptionFor(manifest, worn) : undefined;
  const picked = pick !== undefined;
  const state = picked ? "In this loadout" : empty ? "Not set" : "Wearing now";
  const wearsOther = picked && worn !== undefined && worn !== pick;
  const name = empty ? KIND_LABEL[kind] : (shown?.name ?? KIND_LABEL[kind]);
  const note = wearsOther && wornOption ? `${state}. Wearing ${wornOption.name} now.` : state;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipLabel label={<PlugTooltip name={name} suffix={KIND_LABEL[kind]} description={note} />}>
        <PopoverTrigger
          aria-label={`${KIND_LABEL[kind]} on ${targetName}: ${name}, ${state.toLowerCase()}`}
          aria-description={note}
          className={cn(SLOT_CLASS, picked ? CELL_PICKED : CELL_IDLE)}
        >
          <ItemIcon icon={shown?.icon} size={32} className={cn(empty ? "opacity-30" : !picked && "opacity-60")} />
        </PopoverTrigger>
      </TooltipLabel>
      <PopoverContent align="end" className="d2-frost w-96 max-w-[calc(100vw-2rem)] gap-2 p-2">
        {open && (
          <FashionPicker
            kind={kind}
            targetName={targetName}
            getOptions={getOptions}
            manifest={manifest}
            unlocks={unlocks}
            pick={pick}
            clearLabel={worn === undefined ? "Clear" : "Use what it wears"}
            pickAll={pickAll && { checked: pickAll.checked, onCheckedChange: pickAll.onCheckedChange }}
            onPick={(hash) => {
              if (pickAll?.checked) pickAll.onPick(hash);
              else onPick(hash);
              setOpen(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The most cells a search shows at once; a search box narrows hundreds of shaders. */
const MAX_SHOWN = 240;

function FashionPicker({
  kind,
  targetName,
  getOptions,
  manifest,
  unlocks,
  pick,
  clearLabel,
  pickAll,
  onPick,
}: {
  kind: CosmeticKind;
  targetName: string;
  getOptions: () => FashionOptions;
  /** What the link that clears the pick says. */
  clearLabel: string;
  pickAll?: { checked: boolean; onCheckedChange: (checked: boolean) => void };
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
  pick: number | undefined;
  onPick: (hash: number | undefined) => void;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  // The picker mounts when it opens, so this runs once per opening.
  const [options] = useState(getOptions);
  const groups = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const shaderTerms = kind === "shader" && q ? compileShaderQuery(q) : undefined;
    // Shaders also match a color ("pink"), read off their icons (shader-colors.ts).
    const match = (o: FashionOption) =>
      !q || (shaderTerms ? shaderMatchesCompiled(o.hash, o.name, shaderTerms) : o.name.toLowerCase().includes(q));
    const list =
      kind === "shader"
        ? [{ heading: "Shaders", items: options.shaders.filter(match) }]
        : [
            { heading: "Ornaments", items: options.ornaments.filter(match) },
            { heading: "Exotic ornaments", items: options.exoticOrnaments.filter(match) },
          ];
    let left = MAX_SHOWN;
    return list
      .map((g) => {
        const items = g.items.slice(0, Math.max(0, left));
        left -= items.length;
        return { ...g, items };
      })
      .filter((g) => g.items.length > 0);
  }, [kind, options, deferredQuery]);
  const defaultOption = fashionOptionFor(manifest, DEFAULT_COSMETIC_HASH[kind]);
  const tooltipHandle = useMemo(() => BaseTooltip.createHandle<FashionOption>(), []);
  const label = KIND_LABEL[kind].toLowerCase();

  const cell = (option: FashionOption, hint?: string) => {
    const selected = option.hash === pick;
    return (
      <TooltipTrigger
        key={option.hash}
        handle={tooltipHandle}
        payload={hint ? { ...option, description: hint } : option}
        render={
          <button
            type="button"
            aria-pressed={selected}
            aria-label={option.name}
            onClick={() => onPick(option.hash)}
            className={cn(CELL_CLASS, selected ? CELL_PICKED : CELL_IDLE)}
          >
            <ItemIcon icon={option.icon} size={48} />
          </button>
        }
      />
    );
  };

  return (
    <>
      {pickAll && (
        <label className="flex cursor-pointer items-center gap-2 px-1 text-xs">
          <Checkbox checked={pickAll.checked} onCheckedChange={(checked) => pickAll.onCheckedChange(checked === true)} />
          Apply to all slots
        </label>
      )}
      <div className="flex items-center gap-2">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={kind === "shader" ? "Search shaders by name or color" : `Search ${label}s`}
          aria-label={`Search ${label}s for ${targetName}`}
          autoFocus
          className="min-w-0 flex-1"
        />
        {pick !== undefined && (
          <button
            type="button"
            onClick={() => onPick(undefined)}
            className="text-foreground/70 hover:text-foreground shrink-0 cursor-pointer text-xs underline-offset-2 hover:underline"
          >
            {clearLabel}
          </button>
        )}
      </div>
      <div className="d2-scroll -m-1 flex max-h-96 flex-col gap-2 overflow-y-auto overscroll-contain p-1">
        <div className="grid grid-cols-[repeat(auto-fill,3.5rem)] gap-1">
          {defaultOption && cell({ ...defaultOption, name: "Default" }, DEFAULT_HINT[kind])}
        </div>
        {groups.map((g) => (
          <section key={g.heading} aria-label={g.heading} className="flex flex-col gap-1">
            <span className="d2-label text-[10px] leading-4">{g.heading}</span>
            <div className="grid grid-cols-[repeat(auto-fill,3.5rem)] gap-1">
              {g.items.map((o) => cell(o))}
            </div>
          </section>
        ))}
        {!unlocks ? (
          <p className="text-muted-foreground text-xs">Loading your unlocked {label}s…</p>
        ) : groups.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {query ? `No unlocked ${label}s match.` : `No unlocked ${label}s fit this piece.`}
          </p>
        ) : null}
      </div>
      <BaseTooltip.Root handle={tooltipHandle} disableHoverablePopup>
        {({ payload }) =>
          payload !== undefined ? (
            <TooltipContent>
              <PlugTooltip name={payload.name} description={payload.description} />
            </TooltipContent>
          ) : null
        }
      </BaseTooltip.Root>
    </>
  );
}
