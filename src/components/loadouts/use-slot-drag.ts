"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { flushSync } from "react-dom";

/** Pointer travel that turns a press into a drag; anything less is still a click. */
const DRAG_SLOP_PX = 5;

interface SlotPress {
  /** The pointer dragging it; others (a finger while the mouse drags) are ignored. */
  pointerId: number;
  from: number;
  startX: number;
  startY: number;
  /** Where in the tile it was pressed. */
  grabX: number;
  grabY: number;
  size: number;
  /** It has moved far enough to be a drag. */
  lifted: boolean;
}

interface SlotDrag {
  from: number;
  /** The other slot under the pointer, where it would land. */
  over: number | undefined;
  /** Top left of the dragged emblem, measured from the grid's and held inside it. */
  x: number;
  y: number;
  size: number;
}

const tileAt = (grid: HTMLElement, index: number) =>
  grid.querySelector<HTMLElement>(`[data-slot-index="${index}"]`);

/**
 * Slide the emblem now in slot `index` there from `start` (its top left, on screen).
 * `zIndex` keeps it above the other emblems (whose edge is at 10) and under the slot
 * numbers (20).
 */
function slideEmblem(grid: HTMLElement, index: number, start: { left: number; top: number }, zIndex: number) {
  const tile = tileAt(grid, index);
  const emblem = tile?.querySelector<HTMLElement>("[data-slot-emblem]");
  if (!tile || !emblem || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const end = tile.getBoundingClientRect();
  emblem.animate(
    [
      { transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)`, zIndex },
      { transform: "none", zIndex },
    ],
    { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

/**
 * Dragging a tile of the slot grid onto another. Pointer events, because Firefox won't
 * start a native drag on a <button>. Mouse and pen only: a finger on the grid scrolls the
 * page, and holding one still opens the tile's tooltip. Escape, or letting go outside
 * another slot, cancels. On release the emblem slides into its slot from where it was let
 * go, and one it swapped with slides across to the old slot.
 */
export function useSlotDrag(onMove: ((from: number, to: number) => void) | undefined) {
  const press = useRef<SlotPress | null>(null);
  const [drag, setDrag] = useState<SlotDrag | null>(null);
  const end = () => {
    press.current = null;
    setDrag(null);
  };

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      press.current = null;
      setDrag(null);
    };
    document.addEventListener("keydown", cancel, { capture: true });
    return () => document.removeEventListener("keydown", cancel, { capture: true });
  }, [dragging]);

  const pressOf = (e: PointerEvent<HTMLElement>) =>
    press.current?.pointerId === e.pointerId ? press.current : null;

  /** Where the dragged emblem sits for this event: its top left, held inside the grid. */
  const emblemSpot = (e: PointerEvent<HTMLElement>, p: SlotPress) => {
    const grid = e.currentTarget.getBoundingClientRect();
    const within = (v: number, max: number) => Math.max(0, Math.min(max - p.size, v));
    return {
      x: within(e.clientX - grid.left - p.grabX, grid.width),
      y: within(e.clientY - grid.top - p.grabY, grid.height),
    };
  };

  const slotUnder = (e: PointerEvent<HTMLElement>, from: number): number | undefined => {
    const tile = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-slot-index]");
    if (!tile || !e.currentTarget.contains(tile)) return undefined;
    const index = Number(tile.dataset.slotIndex);
    return index === from ? undefined : index;
  };

  return {
    /** Null once the set can't be edited, even mid-drag. */
    drag: onMove ? drag : null,

    startPress: (e: PointerEvent<HTMLElement>, from: number) => {
      if (!onMove || press.current?.lifted || e.button !== 0 || e.pointerType === "touch") return;
      const tile = e.currentTarget.getBoundingClientRect();
      press.current = {
        pointerId: e.pointerId,
        from,
        startX: e.clientX,
        startY: e.clientY,
        grabX: e.clientX - tile.left,
        grabY: e.clientY - tile.top,
        size: tile.width,
        lifted: false,
      };
    },

    gridProps: {
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const p = pressOf(e);
        if (!p) return;
        // Released outside the grid before it became a drag.
        if (!(e.buttons & 1)) return end();
        if (!p.lifted) {
          if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < DRAG_SLOP_PX) return;
          // The grid takes the pointer only now, so a plain click still reaches its tile.
          e.currentTarget.setPointerCapture(e.pointerId);
          p.lifted = true;
        }
        setDrag({ from: p.from, over: slotUnder(e, p.from), size: p.size, ...emblemSpot(e, p) });
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        const p = pressOf(e);
        if (!p?.lifted) {
          if (p) end();
          return;
        }
        const grid = e.currentTarget;
        const to = onMove && slotUnder(e, p.from);
        const { left, top } = grid.getBoundingClientRect();
        const { x, y } = emblemSpot(e, p);
        // The slides start from the new arrangement, so it has to be on screen first.
        flushSync(() => {
          end();
          if (to !== undefined) onMove?.(p.from, to);
        });
        // Dropped nowhere, it slides back.
        slideEmblem(grid, to ?? p.from, { left: left + x, top: top + y }, 16);
        const swappedWith = to === undefined ? null : tileAt(grid, to);
        if (swappedWith) slideEmblem(grid, p.from, swappedWith.getBoundingClientRect(), 15);
      },
      onPointerCancel: (e: PointerEvent<HTMLElement>) => {
        if (pressOf(e)) end();
      },
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
        // A pen's press is held by its tile until the grid takes it; that isn't the end.
        if (e.target === e.currentTarget && pressOf(e)) end();
      },
      // The emblems are images, which the browser would otherwise drag itself.
      onDragStart: (e: { preventDefault: () => void }) => {
        if (onMove) e.preventDefault();
      },
    },
  };
}
