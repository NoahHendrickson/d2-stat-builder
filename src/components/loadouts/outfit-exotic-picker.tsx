"use client";

import { useState, type ReactElement } from "react";
import { CLASS_NAMES, SLOT_LABELS } from "@/lib/armory/stats";
import type { OutfitExotic } from "@/lib/loadouts/outfits";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { ArmorThumb } from "@/components/armor-thumb";
import { cn } from "@/lib/utils";

/**
 * Pick the exotic an outfit is built around: the player's own exotic armor, by class
 * (or just one class), with a way to go without one. `trigger` is the button that opens it.
 */
export function OutfitExoticPicker({
  exotics,
  classType,
  current,
  trigger,
  onPick,
}: {
  exotics: readonly OutfitExotic[];
  /** Only this class's exotics; undefined lists every class. */
  classType?: number;
  current?: number;
  trigger: ReactElement;
  /** null: no exotic. */
  onPick: (exotic: OutfitExotic | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = open ? query.trim().toLowerCase() : "";
  const shown = open
    ? exotics.filter(
        (e) =>
          (classType === undefined || e.classType === classType) &&
          (!q || e.name.toLowerCase().includes(q) || SLOT_LABELS[e.slot].toLowerCase().includes(q)),
      )
    : [];
  const classes = open ? [...new Set(shown.map((e) => e.classType))] : [];
  const pick = (exotic: OutfitExotic | null) => {
    setOpen(false);
    setQuery("");
    onPick(exotic);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent align="start" className="d2-frost w-96 max-w-[calc(100vw-2rem)] gap-2 p-2">
        {open && (
          <>
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search exotics"
              aria-label="Search exotics"
              autoFocus
            />
            <p className="text-muted-foreground px-1 text-xs">Build the outfit around an exotic, then pick the rest.</p>
            <div className="d2-scroll -m-1 flex max-h-96 flex-col gap-3 overflow-y-auto overscroll-contain p-1">
              {classes.map((c) => (
                <section key={c} aria-label={`${CLASS_NAMES[c] ?? "Any class"} exotics`} className="flex flex-col gap-1">
                  {classType === undefined && <h3 className="d2-label px-1">{CLASS_NAMES[c]}</h3>}
                  {shown
                    .filter((e) => e.classType === c)
                    .map((exotic) => (
                      <button
                        key={exotic.itemHash}
                        type="button"
                        aria-pressed={exotic.itemHash === current}
                        aria-label={exotic.name}
                        onClick={() => pick(exotic)}
                        className={cn(
                          "flex min-w-0 cursor-pointer items-center gap-2 p-1 text-left outline-none",
                          exotic.itemHash === current
                            ? "bg-foreground/8"
                            : "hover:bg-foreground/6 focus-visible:bg-foreground/6",
                        )}
                      >
                        <ArmorThumb icon={exotic.icon} size={40} />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-sm">{exotic.name}</span>
                          <span className="text-muted-foreground text-xs">{SLOT_LABELS[exotic.slot]}</span>
                        </span>
                      </button>
                    ))}
                </section>
              ))}
              {shown.length === 0 && (
                <p className="text-muted-foreground px-1 text-xs">
                  {q ? "No exotic matches." : "No exotic armor for this class in your inventory."}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => pick(null)}
              className="text-foreground/70 hover:text-foreground cursor-pointer self-start px-1 text-xs underline-offset-2 hover:underline"
            >
              No exotic
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
