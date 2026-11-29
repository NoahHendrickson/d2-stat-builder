import type { ArmorSlot } from "@/lib/armory/stats";
import { cn } from "@/lib/utils";

/**
 * A solid silhouette for an armor slot, after Bungie's own "Armor" Collections icon (a flat
 * helm with a T-shaped visor). Bungie's data has no per-slot icons, so the other four are
 * drawn to match it. Even-odd fills cut the seams.
 */
const PATHS: Record<ArmorSlot, string> = {
  // The helm, as in Bungie's icon: a dome over cheek guards, a T-slot open at the chin.
  helmet:
    "M12 2.25c-4.4 0-7.5 3.1-7.5 7.6v6.4l4.6 5.5h1.6v-8.5H8.2v-3h7.6v3h-2.5v8.5h1.6l4.6-5.5V9.85c0-4.5-3.1-7.6-7.5-7.6z",
  // A gauntlet: four plated fingers, a thumb, a cuff, with seams at the knuckles and wrist.
  arms:
    "M8.2 3.4a1.45 1.45 0 0 1 2.9 0v4.9h.5V2.7a1.45 1.45 0 0 1 2.9 0v5.6h.5V3.6a1.45 1.45 0 0 1 2.9 0v5.6h.4V6.8a1.45 1.45 0 0 1 2.9 0v6.9c0 2.1-.9 3.7-2.4 4.8V22H8.5v-3.4C6.6 17.5 5 15.6 5 13.2V9.6a1.5 1.5 0 0 1 3-.1V3.4z" +
    "M8 11.4h11.7v1.3H8zM8.5 18.5h9.8v1.2H8.5z",
  // A chest plate: pauldrons, a collar notch, a center ridge.
  chest:
    "M7.6 2.6 12 4.8l4.4-2.2 5.1 2.9v5.9l-2.7 1.1v6.6L12 22.4 5.2 19.1v-6.6l-2.7-1.1V5.5z" +
    "M11.35 6.2h1.3v14.6h-1.3zM5.2 11.2h3v1.2h-3zM15.8 11.2h3v1.2h-3z",
  // A greave and boot: knee guard, shin, a sole, with a seam under the knee.
  legs:
    "M7.6 1.9h7.6v5.8l-1.1 2.1v5.1l1.2 2.1h4.6c1 0 1.6.7 1.6 1.6V22H7.9l.6-7.1V9.6L7.6 7.6z" +
    "M8.4 8.1h6.2v1.3H8.4z",
  // A class item (cloak, mark, bond): a hanging banner with a chevron crest.
  classItem:
    "M4.8 2h14.4v14.2L12 22.2l-7.2-6z" +
    "M7.8 7.6 12 11.8l4.2-4.2 1.1 1.1L12 14 6.7 8.7z",
};

export function ArmorSlotGlyph({ slot, className }: { slot: ArmorSlot; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={cn("size-6", className)}>
      <path d={PATHS[slot]} fillRule="evenodd" />
    </svg>
  );
}
