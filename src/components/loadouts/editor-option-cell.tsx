"use client";

import {
  createContext,
  use,
  useDeferredValue,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

/** Whether option cells render their icon and tooltip yet. Everywhere but the editor drawer's opening render, they do. */
const CellsLive = createContext(true);

/**
 * Holds the loadout editor's ~180 option cells back to plain tiles for the render that
 * opens the drawer, so it can start sliding in at its final height on the next frame.
 * The icons and tooltips follow in the deferred render React schedules right after,
 * which looks like the icons loading. The value is held here, above the form, so
 * switching loadouts while the drawer is open (which remounts the form) keeps them.
 */
export function EditorCellsLiveGate({ open, children }: { open: boolean; children: ReactNode }) {
  return <CellsLive value={useDeferredValue(open, false)}>{children}</CellsLive>;
}

/**
 * One 56px option tile in the loadout editor (a mod or a subclass plug, Figma 22:8202).
 * Pressed = emphatic outline on a light fill; blocked = not clickable and usually at 40%;
 * otherwise a hover ring and fill. Tinted tiles carry their own background, so they
 * skip the neutral fills.
 */
export function EditorOptionCell({
  label,
  pressed,
  blocked = false,
  dim = blocked,
  tinted = false,
  idleBorder = "border-foreground/25 hover:border-foreground/70",
  onClick,
  className,
  style,
  icon,
  children,
  tooltip,
}: {
  label: string;
  pressed: boolean;
  /** Can't be picked now. */
  blocked?: boolean;
  /** Drop a blocked tile to 40% (off when a badge on it must stay readable). */
  dim?: boolean;
  /** The tile has a tinted background of its own. */
  tinted?: boolean;
  /** Border classes for an unpressed, pickable tile. */
  idleBorder?: string;
  onClick: () => void;
  className?: string;
  style?: CSSProperties;
  /** The artwork, rendered once the cells are live. */
  icon: ReactNode;
  /** Always rendered: badges, a placeholder for a missing icon. */
  children?: ReactNode;
  /** Wraps the tile in its tooltip once the cells are live. */
  tooltip: (cell: ReactElement) => ReactNode;
}) {
  const live = use(CellsLive);
  const cell = (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      aria-disabled={blocked || undefined}
      onClick={onClick}
      style={style}
      className={cn(
        "relative flex size-14 shrink-0 items-center justify-center rounded-none border transition-[opacity,border-color,background-color,box-shadow,outline-offset] outline-none focus-visible:d2-tile-selected",
        pressed
          ? cn("border-foreground cursor-pointer d2-tile-selected", !tinted && "bg-foreground/10")
          : cn(
              "d2-hover-ring",
              blocked
                ? cn("cursor-not-allowed border-foreground/20", dim && "opacity-40")
                : cn(
                    "cursor-pointer",
                    idleBorder,
                    !tinted && "hover:bg-foreground/6 focus-visible:bg-foreground/6",
                  ),
            ),
        className,
      )}
    >
      {live && icon}
      {children}
    </button>
  );
  return live ? tooltip(cell) : cell;
}
