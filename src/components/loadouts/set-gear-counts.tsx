"use client";

import { ARMOR_SLOTS, WEAPON_SLOTS, type ArmorSlot, type WeaponSlot } from "@/lib/armory/stats";
import type { SetGearCounts } from "@/lib/loadouts/set-gear-counts";
import { ArmorSlotGlyph } from "@/components/loadouts/armor-slot-glyph";
import { TooltipLabel } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const NOUNS: Record<ArmorSlot | WeaponSlot, [one: string, many: string]> = {
  helmet: ["helmet", "helmets"],
  arms: ["pair of arms", "pairs of arms"],
  chest: ["chest piece", "chest pieces"],
  legs: ["pair of legs", "pairs of legs"],
  classItem: ["class item", "class items"],
  kinetic: ["kinetic weapon", "kinetic weapons"],
  energy: ["energy weapon", "energy weapons"],
  power: ["power weapon", "power weapons"],
};

const WEAPON_LABELS: Record<WeaponSlot, string> = { kinetic: "Kinetic", energy: "Energy", power: "Power" };

const describe = (slot: ArmorSlot | WeaponSlot, n: number) => `${n} ${NOUNS[slot][n === 1 ? 0 : 1]}`;

/** One slot's count; hovering it names the slot in words. */
function Count({ slot, n, children }: { slot: ArmorSlot | WeaponSlot; n: number; children: React.ReactNode }) {
  return (
    <TooltipLabel label={describe(slot, n)}>
      <li className={cn("text-muted-foreground flex items-center gap-1 text-sm tabular-nums", n === 0 && "opacity-50")}>
        {children}
        <span aria-hidden className="text-foreground">
          {n}
        </span>
        <span className="sr-only">{describe(slot, n)}</span>
      </li>
    </TooltipLabel>
  );
}

/**
 * How many different pieces an activity set uses in each slot (see setGearCounts): the
 * armor slots as glyphs, then the weapon slots when any of its loadouts has a weapon.
 */
export function SetGearCountsRow({ counts, classType }: { counts: SetGearCounts; classType: number }) {
  const hasWeapons = WEAPON_SLOTS.some((s) => counts[s] > 0);
  return (
    <div className="flex flex-col gap-1.5 px-1">
      <ul aria-label="Armor this set uses" className="flex items-center justify-between">
        {ARMOR_SLOTS.map((slot) => (
          <Count key={slot} slot={slot} n={counts[slot]}>
            <ArmorSlotGlyph slot={slot} classType={classType} className="size-4" />
          </Count>
        ))}
      </ul>
      {hasWeapons && (
        <ul aria-label="Weapons this set uses" className="flex items-center justify-between">
          {WEAPON_SLOTS.map((slot) => (
            <Count key={slot} slot={slot} n={counts[slot]}>
              <span aria-hidden className="text-xs">
                {WEAPON_LABELS[slot]}
              </span>
            </Count>
          ))}
        </ul>
      )}
    </div>
  );
}
