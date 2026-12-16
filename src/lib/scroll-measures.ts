/**
 * Re-measure registered elements when something moves them against the viewport: a
 * scroll of the page or of a scroller around (or inside) one of them, or a window
 * resize. One passive capture listener and one resize listener serve every element,
 * scrolls of unrelated popovers and drawers are ignored, and a frame's worth of events
 * runs every measure once, in the next animation frame, so all the reads land together.
 */
export function createScrollMeasures(
  env: {
    document: Pick<Document, "addEventListener" | "removeEventListener">;
    window: Pick<Window, "addEventListener" | "removeEventListener">;
    requestAnimationFrame: (cb: () => void) => number;
    cancelAnimationFrame: (id: number) => void;
  } = globalThis as never,
) {
  const measures = new Map<Node, () => void>();
  let frame = 0;

  const run = () => {
    frame = 0;
    for (const measure of measures.values()) measure();
  };
  const schedule = () => {
    if (frame === 0) frame = env.requestAnimationFrame(run);
  };
  const onScroll = (e: Event) => {
    // Already measuring on the next frame: skip target-containment walks on repeat events.
    if (frame !== 0) return;
    const target = e.target as Node | null;
    if (target === (env.document as unknown) || target === (env.window as unknown)) {
      schedule();
      return;
    }
    if (!target) return;
    for (const el of measures.keys()) {
      if (target.contains(el) || el.contains(target)) {
        schedule();
        return;
      }
    }
  };

  /** Measure `el` with `measure` from now on; the returned function stops it. */
  return function register(el: Node, measure: () => void): () => void {
    if (measures.size === 0) {
      env.document.addEventListener("scroll", onScroll, { capture: true, passive: true });
      env.window.addEventListener("resize", schedule, { passive: true });
    }
    measures.set(el, measure);
    return () => {
      measures.delete(el);
      if (measures.size > 0) return;
      env.document.removeEventListener("scroll", onScroll, { capture: true });
      env.window.removeEventListener("resize", schedule);
      if (frame !== 0) env.cancelAnimationFrame(frame);
      frame = 0;
    };
  };
}
