"use client"

import * as React from "react"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"

import { cn } from "@/lib/utils"
import { createValueStore, useStoreValue, type ValueStore } from "@/lib/value-store"

// App-specific fork of @noey-ui/slider: keeps the achievable-ceiling overlay,
// hover/drag value tooltip and `sliderValueLeft` (used by builder-panel ticks),
// styled to Figma 73:1613: a 10px well inside a frame that sits 2px out
// (a pseudo-element carrying the app's centre-bright line, so it costs no
// layout), the green `d2-fill` wearing the same line in white, a
// white/12 "achievable" fill behind it, and a 2px white thumb, 16px tall so it spans
// the frame, on the fill's edge.
// Re-adding from the registry with --overwrite will drop those features.

function clampNumber(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n))
}

/** Thumb width in px — keep in sync with the Thumb's `w-*` class. */
const THUMB_PX = 2

function sliderFraction(value: number, min: number, max: number) {
  return max <= min ? 0 : (value - min) / (max - min)
}

/**
 * CSS `left` for the thumb's center at `value`. The thumb is edge-aligned
 * (inset so it never overhangs the track), so its center runs from
 * THUMB_PX/2 to width - THUMB_PX/2 rather than 0% to 100%.
 */
function sliderValueLeft(value: number, min: number, max: number): string {
  const fraction = sliderFraction(value, min, max)
  return `calc(${fraction * 100}% + ${THUMB_PX / 2 - THUMB_PX * fraction}px)`
}

type HoverState = { x: number; value: number; dragging: boolean } | null

/**
 * Hover/drag value badge, subscribed to its own ValueStore so moving the pointer across
 * the slider doesn't re-render `Slider` or Base UI's primitives on every pointermove frame.
 */
function SliderHoverBadge({
  store,
  controlledValue,
}: {
  store: ValueStore<HoverState>
  controlledValue: number | null
}) {
  const hover = useStoreValue(store)
  if (hover == null) return null
  return (
    <div
      data-slot="slider-tooltip"
      aria-hidden
      className="pointer-events-none absolute bottom-full left-0 z-10 mb-1.5 rounded-[4px] border border-foreground/15 bg-popover px-1.5 py-0.5 text-[11px] font-medium text-popover-foreground tabular-nums shadow-[0_6px_16px_rgb(0_0_0/0.5)]"
      style={{ transform: `translate3d(${hover.x}px, 0, 0) translateX(-50%)` }}
    >
      {hover.dragging && controlledValue != null ? controlledValue : hover.value}
    </div>
  )
}

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  step = 1,
  ceiling,
  invalid = false,
  ...props
}: SliderPrimitive.Root.Props & {
  /** Optional achievable-maximum overlay: a lighter fill from `min` up to this value. */
  ceiling?: number
  /** The value is one that can't be met: the bar's frame turns red (see d2-bar-invalid). */
  invalid?: boolean
}) {
  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min, max]

  const horizontal = props.orientation !== "vertical"

  // Hover/drag tooltip: `x` is the badge anchor relative to the control; `value`
  // is what a click at the cursor would set, mirroring Base UI's edge-aligned
  // pointer mapping: the usable range is the control width minus the thumb,
  // offset by half a thumb (control has no horizontal padding/border).
  const [hoverStore] = React.useState(() => createValueStore<HoverState>(null))
  const draggingRef = React.useRef(false)
  // The control's box, measured at most once per animation frame: pointer events can
  // arrive several times per frame, and a layout read per event forces synchronous
  // layout while the thumb is animating. Caching for one frame bounds that cost while
  // never going stale past a frame — scrolls, resizes, remounts, and layout shifts
  // (a scrollbar appearing, a section expanding) are all picked up on the next move.
  const rectRef = React.useRef<DOMRect | null>(null)
  const rectFrame = React.useRef(0)
  const measure = (el: HTMLElement): DOMRect => {
    const rect = el.getBoundingClientRect()
    rectRef.current = rect
    cancelAnimationFrame(rectFrame.current)
    rectFrame.current = requestAnimationFrame(() => {
      rectRef.current = null
    })
    return rect
  }
  const forget = () => {
    rectRef.current = null
    cancelAnimationFrame(rectFrame.current)
  }
  React.useEffect(() => forget, [])

  function updateHover(e: React.PointerEvent<HTMLDivElement>) {
    if (!horizontal || max <= min) return
    const rect = rectRef.current ?? measure(e.currentTarget)
    const range = rect.width - THUMB_PX
    if (range <= 0) return
    const fraction = clampNumber(
      (e.clientX - rect.left - THUMB_PX / 2) / range,
      0,
      1
    )
    const raw = min + fraction * (max - min)
    const snapped = clampNumber(
      Math.round((raw - min) / step) * step + min,
      min,
      max
    )
    hoverStore.set({
      x: THUMB_PX / 2 + fraction * range,
      value: snapped,
      dragging: draggingRef.current,
    })
  }

  // While dragging a controlled single-value slider, show the actual value —
  // exact even when the thumb was grabbed off-center. Ranges and uncontrolled
  // sliders fall back to the cursor-derived value.
  const controlledValue =
    value != null && (!Array.isArray(value) || value.length === 1)
      ? Array.isArray(value)
        ? value[0]
        : value
      : null

  return (
    <SliderPrimitive.Root
      className={cn("data-horizontal:w-full data-vertical:h-full", className)}
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      step={step}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control
        className="group/slider relative flex w-full touch-none items-center select-none data-disabled:opacity-40 data-horizontal:py-1.5 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col"
        onPointerMove={updateHover}
        onPointerDown={(e) => {
          measure(e.currentTarget) // fresh box for the committed value
          draggingRef.current = true
          updateHover(e)
        }}
        onPointerUp={() => {
          draggingRef.current = false
          const cur = hoverStore.get()
          if (cur?.dragging) hoverStore.set({ ...cur, dragging: false })
        }}
        onPointerLeave={() => {
          forget()
          draggingRef.current = false
          hoverStore.set(null)
        }}
        onPointerCancel={() => {
          forget()
          draggingRef.current = false
          hoverStore.set(null)
        }}
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          data-invalid={invalid || undefined}
          // box-content: Base UI sets `height: inherit` (horizontal) / `width: inherit`
          // (vertical) on the Indicator, so the track's declared size must be its
          // inner size. The 10px well; the frame is a ::before 3px outside it
          // (2px gap + the 1px line).
          className={cn(
            "relative box-content grow rounded-none select-none before:pointer-events-none before:absolute before:-inset-[3px] before:d2-line before:content-[''] normal:overflow-hidden normal:rounded-full normal:bg-foreground/16 normal:before:content-none data-horizontal:normal:h-2 data-horizontal:h-2.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-2.5",
            invalid && "d2-bar-invalid"
          )}
        >
          {ceiling != null && (
            <div
              data-slot="slider-ceiling"
              aria-hidden
              className="absolute inset-0 origin-left bg-foreground/12 normal:bg-foreground/24 transition-transform duration-300 ease-out"
              style={{
                transform: `scaleX(${clampNumber(sliderFraction(ceiling, min, max), 0, 1)})`,
              }}
            />
          )}
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="d2-line-white d2-fill select-none normal:rounded-full data-horizontal:h-full data-vertical:w-full data-vertical:[--fill-to:top]"
          />
        </SliderPrimitive.Track>
        <SliderHoverBadge store={hoverStore} controlledValue={controlledValue} />
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            className="relative block h-4 w-0.5 shrink-0 rounded-none bg-foreground normal:h-3.5 normal:w-1 normal:rounded-full transition-[box-shadow] select-none after:absolute after:-inset-x-3 after:-inset-y-2 hover:shadow-[0_0_6px_color-mix(in_srgb,var(--foreground)_60%,transparent)] focus-visible:shadow-[0_0_0_1px_var(--foreground),0_0_8px_color-mix(in_srgb,var(--foreground)_60%,transparent)] focus-visible:outline-hidden active:shadow-[0_0_8px_color-mix(in_srgb,var(--foreground)_80%,transparent)] disabled:pointer-events-none disabled:opacity-50"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

export { Slider, sliderValueLeft }
