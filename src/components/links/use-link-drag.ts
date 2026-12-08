"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { SavedLink } from "@/lib/links/links";
import type { RowDrag } from "@/lib/move-item";

/** Pointer travel that turns a press into a drag; anything less is still a click. */
const DRAG_SLOP_PX = 5;
/** Dragging this close to the list's top or bottom edge, or past it, scrolls it. */
const SCROLL_EDGE_PX = 12;
const MAX_SCROLL_PX_PER_FRAME = 8;

interface LinkPress {
  /** The pointer dragging it; others (a finger while the mouse drags) are ignored. */
  pointerId: number;
  /** The list when it was pressed. If it changes mid-drag (another tab, a sync), the drag is off. */
  links: readonly SavedLink[];
  from: number;
  startX: number;
  startY: number;
  startScroll: number;
  pitch: number;
  /** Where the pointer is now. */
  clientY: number;
  /** It has moved far enough to be a drag. */
  lifted: boolean;
}

interface LinkDrag extends RowDrag {
  links: readonly SavedLink[];
}

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function dragAt(list: HTMLElement, p: LinkPress): LinkDrag {
  const { links, from, pitch } = p;
  const travel = p.clientY - p.startY + list.scrollTop - p.startScroll;
  const dy = Math.max(-from * pitch, Math.min((links.length - 1 - from) * pitch, travel));
  return { links, from, pitch, dy, to: from + Math.round(dy / pitch) };
}

/**
 * Dragging a row of the Links list to another spot; the rest shift to make room. A mouse
 * drags the row from anywhere, a finger or pen only by its grip (`data-link-grip`), so the list
 * still scrolls and a long press still opens the browser's link menu. Escape cancels.
 */
export function useLinkDrag(links: readonly SavedLink[], onMove: (id: string, to: number) => void) {
  const listRef = useRef<HTMLUListElement>(null);
  const press = useRef<LinkPress | null>(null);
  /** The last press became a drag, so the click its release may send isn't one. */
  const dragged = useRef(false);
  const [drag, setDrag] = useState<LinkDrag | null>(null);
  const end = () => {
    press.current = null;
    setDrag(null);
  };

  /** Follow the pointer, or the list scrolling under it. */
  const track = () => {
    if (listRef.current && press.current?.lifted) setDrag(dragAt(listRef.current, press.current));
  };

  const live = drag?.links === links ? drag : null;
  const dragging = live !== null;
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
    let frame = requestAnimationFrame(function scroll() {
      frame = requestAnimationFrame(scroll);
      const list = listRef.current;
      const p = press.current;
      if (!list || !p) return;
      const { top, bottom } = list.getBoundingClientRect();
      const above = top + SCROLL_EDGE_PX - p.clientY;
      const below = p.clientY - (bottom - SCROLL_EDGE_PX);
      const step = (past: number) => Math.min(MAX_SCROLL_PX_PER_FRAME, Math.ceil(past / 3));
      const before = list.scrollTop;
      if (above > 0) list.scrollTop -= step(above);
      else if (below > 0) list.scrollTop += step(below);
      if (list.scrollTop !== before) setDrag(dragAt(list, p));
    });
    return () => {
      document.removeEventListener("keydown", cancel, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [dragging]);

  const pressOf = (e: PointerEvent<HTMLElement>) =>
    press.current?.pointerId === e.pointerId ? press.current : null;

  return {
    drag: live,

    listProps: {
      ref: listRef,
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (press.current?.lifted) return;
        dragged.current = false;
        const list = e.currentTarget;
        const target = e.target as Element;
        // A row's menu is a React child but lives outside the list.
        if (e.button !== 0 || links.length < 2 || !list.contains(target)) return;
        const grip = target.closest("[data-link-grip]");
        if (!grip && (e.pointerType !== "mouse" || target.closest("button"))) return;
        const rows = [...list.children] as HTMLElement[];
        const from = rows.findIndex((row) => row.contains(target));
        if (from < 0) return;
        press.current = {
          pointerId: e.pointerId,
          links,
          from,
          startX: e.clientX,
          startY: e.clientY,
          startScroll: list.scrollTop,
          // Not getBoundingClientRect, which counts a drop still sliding in.
          pitch: rows[1]!.offsetTop - rows[0]!.offsetTop,
          clientY: e.clientY,
          lifted: false,
        };
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const p = pressOf(e);
        if (!p) return;
        // Released outside the list before it became a drag.
        if (!(e.buttons & 1)) return end();
        if (!p.lifted) {
          if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < DRAG_SLOP_PX) return;
          // The list takes the pointer only now, so a plain click still reaches its link.
          e.currentTarget.setPointerCapture(e.pointerId);
          p.lifted = true;
          dragged.current = true;
        }
        p.clientY = e.clientY;
        track();
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        const p = pressOf(e);
        if (!p?.lifted) {
          if (p) end();
          return;
        }
        p.clientY = e.clientY;
        const list = e.currentTarget;
        const { from, to } = dragAt(list, p);
        const row = list.children[from];
        const top = row?.getBoundingClientRect().top;
        // The slide starts from the new order, so it has to be on screen first.
        flushSync(() => {
          end();
          if (p.links === links && to !== from) onMove(links[from]!.id, to);
        });
        if (!row?.isConnected || top === undefined || prefersReducedMotion()) return;
        row.animate(
          [
            { transform: `translateY(${top - row.getBoundingClientRect().top}px)`, zIndex: 10 },
            { transform: "none", zIndex: 10 },
          ],
          { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      },
      onPointerCancel: (e: PointerEvent<HTMLElement>) => {
        if (pressOf(e)) end();
      },
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
        // A finger's press is held by its grip until the list takes it; that isn't the end.
        if (e.target === e.currentTarget && pressOf(e)) end();
      },
      onScroll: track,
      // Letting go over the link that was dragged must not open it. Enter on a link
      // (`detail` 0) has no press before it, and always does.
      onClickCapture: (e: MouseEvent<HTMLElement>) => {
        if (!dragged.current || e.detail === 0) return;
        dragged.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
      // The browser would otherwise drag the link itself.
      onDragStart: (e: { preventDefault: () => void }) => e.preventDefault(),
    },
  };
}
