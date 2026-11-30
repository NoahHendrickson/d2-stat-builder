import type { ArmorSlot } from "@/lib/armory/stats";
import { cn } from "@/lib/utils";

/**
 * A solid silhouette for an armor slot, after Bungie's own "Armor" Collections icon (a flat
 * helm with a T-shaped visor). Bungie's data has no per-slot icons, so the others are drawn
 * to match it. Even-odd fills cut the seams.
 */
const PATHS: Record<Exclude<ArmorSlot, "classItem">, string> = {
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
  // A pair of greaves: thigh plates, knee guards, shins, boots turned out.
  legs:
    "M4.6 2H10.8V7.3L10.3 8.6L10.9 10.1L10.4 11.6L9.9 16.9L10.6 18.4V22H2.4C2.4 20.6 3.3 19.7 4.7 19.3L5.7 17.3L5.1 11.6L4.6 10.1L5.2 8.6L4.6 7.3ZM19.4 2H13.2V7.3L13.7 8.6L13.1 10.1L13.6 11.6L14.1 16.9L13.4 18.4V22H21.6C21.6 20.6 20.7 19.7 19.3 19.3L18.3 17.3L18.9 11.6L19.4 10.1L18.8 8.6L19.4 7.3ZM4.8 8.2H10.8V9.1H4.8ZM19.2 8.2H13.2V9.1H19.2Z",
};

/** Class items differ by class: a Titan's mark, a Hunter's cloak, a Warlock's bond. */
const CLASS_ITEM_PATHS: Record<number, string> = {
  // A mark: a belt with a long banner hanging from it, a chevron crest.
  0:
    "M3 2.5h18v3.6H3z" +
    "M7.6 7.2h8.8v11.6L12 22l-4.4-3.2z" +
    "M9.4 10.2 12 12.8l2.6-2.6.9.9L12 14.6l-3.5-3.5z",
  // A cloak: a peaked hood over a cape with a ragged hem, a fold down the back.
  1:
    "M12 2 7.8 6.6V9.2L3.4 21l3-1.3 2.6 1.7 3-1.5 3 1.5 2.6-1.7 3 1.3-4.4-11.8V6.6z" +
    "M12 5.4 9.8 7.9v1.6l2.2-1.3 2.2 1.3V7.9zM11.4 11.2h1.2v8.4h-1.2z",
  // A bond: a band worn on the arm, seen from above, with a gem on its face.
  2:
    "M12 5.5c4.7 0 8.5 1.8 8.5 4.1v4.8c0 2.3-3.8 4.1-8.5 4.1s-8.5-1.8-8.5-4.1V9.6c0-2.3 3.8-4.1 8.5-4.1z" +
    "M12 7.2c-3.5 0-6.4 1.1-6.4 2.4s2.9 2.4 6.4 2.4 6.4-1.1 6.4-2.4-2.9-2.4-6.4-2.4zM12 13.3l1.7 1.9-1.7 1.9-1.7-1.9z",
};

export function ArmorSlotGlyph({
  slot,
  classType,
  className,
}: {
  slot: ArmorSlot;
  /** For the class item: which class's (any class shows a cloak). */
  classType?: number;
  className?: string;
}) {
  const d = slot === "classItem" ? (CLASS_ITEM_PATHS[classType ?? 1] ?? CLASS_ITEM_PATHS[1]) : PATHS[slot];
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={cn("size-6", className)}>
      <path d={d} fillRule="evenodd" />
    </svg>
  );
}
