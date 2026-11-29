"use client";

import { memo, useMemo, useState } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ArmorPiece } from "@/lib/armory/normalize";
import type { Manifest } from "@/lib/manifest/load";
import {
  DEFAULT_ORNAMENT_HASH,
  DEFAULT_SHADER_HASH,
  type CosmeticKind as FashionKind,
} from "@/lib/armory/cosmetics";
import type { SlotFashion } from "@/lib/loadouts/fashion";
import {
  fashionOptionFor,
  fashionOptionsForPiece,
  type FashionOption,
} from "@/lib/loadouts/fashion-options";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { TooltipContent, TooltipLabel, TooltipTrigger } from "@/components/ui/tooltip";
import { PlugTooltip } from "@/components/loadouts/plug-tooltip";
import { ItemIcon } from "@/components/loadouts/item-icon";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<FashionKind, string> = { ornament: "Ornament", shader: "Shader" };
const DEFAULT_HASH: Record<FashionKind, number> = {
  ornament: DEFAULT_ORNAMENT_HASH,
  shader: DEFAULT_SHADER_HASH,
};
/** What the Default cell does, in the picker's words. */
const DEFAULT_HINT: Record<FashionKind, string> = {
  ornament: "Removes the ornament: the piece's own look",
  shader: "Removes the shader",
};

/** The 56px cell look the mod grid uses. */
const CELL_CLASS =
  "relative flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-none border p-1 outline-none transition-[opacity,border-color,background-color,box-shadow,outline-offset] focus-visible:d2-tile-selected";
const CELL_PICKED = "border-foreground bg-foreground/10 d2-tile-selected";
const CELL_IDLE =
  "d2-hover-ring border-foreground/25 hover:border-foreground/70 hover:bg-foreground/6 focus-visible:bg-foreground/6";

export interface PieceFashionProps {
  piece: ArmorPiece;
  manifest: Manifest;
  /** Armory.fashionUnlocks; undefined while unknown (the picker then offers only Default). */
  unlocks: ReadonlySet<number> | undefined;
  /** What the loadout stores for this piece; an absent kind means "leave it alone". */
  picks: SlotFashion | undefined;
  onChange: (piece: ArmorPiece, next: SlotFashion) => void;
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
  picks,
  onChange,
}: PieceFashionProps) {
  const sockets = piece.cosmeticSockets;
  if (!sockets) return null;
  const kinds = (["ornament", "shader"] as const).filter((k) => sockets[k]);
  if (kinds.length === 0) return null;
  return (
    // The mod grids' layout: 56px cells, 4px gaps, and a Clear row that keeps its height.
    <section
      aria-label={`Fashion on ${piece.name}`}
      className="grid grid-cols-[repeat(auto-fill,3.5rem)] gap-1 text-xs"
    >
      <div className="col-span-full flex h-4 justify-end">
        {picks && (picks.ornament !== undefined || picks.shader !== undefined) && (
          <button
            type="button"
            aria-label={`Clear fashion on ${piece.name}`}
            onClick={() => onChange(piece, {})}
            className="text-foreground/70 hover:text-foreground cursor-pointer leading-4 underline-offset-2 hover:underline"
          >
            Clear
          </button>
        )}
      </div>
      {kinds.map((kind) => (
          <FashionCell
            key={kind}
            kind={kind}
            piece={piece}
            manifest={manifest}
            unlocks={unlocks}
            pick={picks?.[kind]}
            worn={sockets[kind]?.plugHash}
            onPick={(hash) => onChange(piece, { ...picks, [kind]: hash })}
          />
        ))}
    </section>
  );
});

function FashionCell({
  kind,
  piece,
  manifest,
  unlocks,
  pick,
  worn,
  onPick,
}: {
  kind: FashionKind;
  piece: ArmorPiece;
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
  pick: number | undefined;
  worn: number | undefined;
  /** undefined: back to "Wearing now" (nothing stored). */
  onPick: (hash: number | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const shown = fashionOptionFor(manifest, pick ?? worn ?? DEFAULT_HASH[kind]);
  const wornOption = worn !== undefined ? fashionOptionFor(manifest, worn) : undefined;
  const picked = pick !== undefined;
  const state = picked ? "In this loadout" : "Wearing now";
  const wearsOther = picked && worn !== undefined && worn !== pick;
  const name = shown?.name ?? KIND_LABEL[kind];
  const note = wearsOther && wornOption ? `${state}. Wearing ${wornOption.name} now.` : state;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipLabel label={<PlugTooltip name={name} suffix={KIND_LABEL[kind]} description={note} />}>
        <PopoverTrigger
          aria-label={`${KIND_LABEL[kind]} on ${piece.name}: ${name}, ${state.toLowerCase()}`}
          aria-description={note}
          className={cn(CELL_CLASS, picked ? CELL_PICKED : CELL_IDLE)}
        >
          <ItemIcon icon={shown?.icon} size={48} className={cn(!picked && "opacity-60")} />
        </PopoverTrigger>
      </TooltipLabel>
      <PopoverContent align="start" className="d2-frost w-96 max-w-[calc(100vw-2rem)] gap-2 p-2">
        {open && (
          <FashionPicker
            kind={kind}
            piece={piece}
            manifest={manifest}
            unlocks={unlocks}
            pick={pick}
            onPick={(hash) => {
              onPick(hash);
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
  piece,
  manifest,
  unlocks,
  pick,
  onPick,
}: {
  kind: FashionKind;
  piece: ArmorPiece;
  manifest: Manifest;
  unlocks: ReadonlySet<number> | undefined;
  pick: number | undefined;
  onPick: (hash: number | undefined) => void;
}) {
  const [query, setQuery] = useState("");
  const options = useMemo(() => fashionOptionsForPiece(manifest, piece, unlocks), [manifest, piece, unlocks]);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (o: FashionOption) => !q || o.name.toLowerCase().includes(q);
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
  }, [kind, options, query]);
  const defaultOption = fashionOptionFor(manifest, DEFAULT_HASH[kind]);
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
      <div className="flex items-center gap-2">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${label}s`}
          aria-label={`Search ${label}s for ${piece.name}`}
          autoFocus
          className="min-w-0 flex-1"
        />
        {pick !== undefined && (
          <button
            type="button"
            onClick={() => onPick(undefined)}
            className="text-foreground/70 hover:text-foreground shrink-0 cursor-pointer text-xs underline-offset-2 hover:underline"
          >
            Use what it wears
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
