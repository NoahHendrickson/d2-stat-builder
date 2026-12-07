"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";

/** Pointer travel that turns a press into a drag; anything less is still a click. */
const DRAG_SLOP_PX = 5;

interface SlotPress {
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

/**
 * Dragging a tile of the slot grid onto another. Pointer events, because Firefox won't
 * start a native drag on a <button>. Mouse and pen only: a finger on the grid scrolls the
 * page, and holding one still opens the tile's tooltip. Escape, or letting go outside
 * another slot, cancels.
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
      if (!onMove || e.button !== 0 || e.pointerType === "touch") return;
      const tile = e.currentTarget.getBoundingClientRect();
      press.current = {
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
        const p = press.current;
        if (!p) return;
        // Released outside the grid before it became a drag.
        if (!(e.buttons & 1)) return end();
        if (!p.lifted) {
          if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < DRAG_SLOP_PX) return;
          // The grid takes the pointer only now, so a plain click still reaches its tile.
          e.currentTarget.setPointerCapture(e.pointerId);
          p.lifted = true;
        }
        const grid = e.currentTarget.getBoundingClientRect();
        const within = (v: number, max: number) => Math.max(0, Math.min(max - p.size, v));
        setDrag({
          from: p.from,
          over: slotUnder(e, p.from),
          x: within(e.clientX - grid.left - p.grabX, grid.width),
          y: within(e.clientY - grid.top - p.grabY, grid.height),
          size: p.size,
        });
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        const p = press.current;
        const to = p?.lifted ? slotUnder(e, p.from) : undefined;
        end();
        if (p && to !== undefined) onMove?.(p.from, to);
      },
      onPointerCancel: end,
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
        // A pen's press is held by its tile until the grid takes it; that isn't the end.
        if (e.target === e.currentTarget) end();
      },
      // The emblems are images, which the browser would otherwise drag itself.
      onDragStart: (e: { preventDefault: () => void }) => {
        if (onMove) e.preventDefault();
      },
    },
  };
}
