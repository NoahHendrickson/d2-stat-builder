import { describe, expect, it, vi } from "vitest";
import { createScrollMeasures } from "./scroll-measures";

/** A node whose `contains` follows a parent chain. */
class FakeNode {
  constructor(readonly parent: FakeNode | null = null) {}
  contains(other: FakeNode | null): boolean {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }
}

function setup() {
  const window = new EventTarget();
  const frames: (() => void)[] = [];
  const env = {
    document: null as unknown,
    window,
    requestAnimationFrame: (cb: () => void) => frames.push(cb),
    cancelAnimationFrame: (id: number) => {
      frames[id - 1] = () => {};
    },
  };
  // A bare EventTarget has no tree to capture through, so the document's scroll
  // listeners are kept here and called with the event's target set by hand.
  const listeners = new Set<(e: Event) => void>();
  env.document = {
    addEventListener: (_: string, l: (e: Event) => void) => listeners.add(l),
    removeEventListener: (_: string, l: (e: Event) => void) => listeners.delete(l),
  } as never;
  const register = createScrollMeasures(env as never);
  const scroll = (target: unknown) => {
    const e = new Event("scroll");
    Object.defineProperty(e, "target", { value: target });
    for (const listener of listeners) listener(e);
  };
  const flush = () => frames.splice(0).forEach((f) => f());
  return { register, scroll, flush, frames, window, document: env.document };
}

describe("createScrollMeasures", () => {
  it("runs every measure once per frame on a page scroll", () => {
    const { register, scroll, flush, frames, document } = setup();
    const a = vi.fn();
    const b = vi.fn();
    register(new FakeNode() as never, a);
    register(new FakeNode() as never, b);
    scroll(document);
    scroll(document);
    expect(frames).toHaveLength(1);
    flush();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("ignores scrolls of unrelated scrollers and reacts to ancestors", () => {
    const { register, scroll, frames } = setup();
    const scroller = new FakeNode();
    const el = new FakeNode(scroller);
    register(el as never, vi.fn());
    scroll(new FakeNode() as never);
    expect(frames).toHaveLength(0);
    scroll(scroller as never);
    expect(frames).toHaveLength(1);
  });

  it("skips containment checks on repeat scroll events while a frame is already queued", () => {
    const { register, scroll, flush, frames } = setup();
    const scroller = new FakeNode();
    const el = new FakeNode(scroller);
    const containsSpy = vi.spyOn(scroller, "contains");
    const measure = vi.fn();
    register(el as never, measure);

    scroll(scroller as never);
    expect(frames).toHaveLength(1);
    expect(containsSpy).toHaveBeenCalledTimes(1);

    scroll(scroller as never);
    scroll(scroller as never);
    expect(frames).toHaveLength(1);
    expect(containsSpy).toHaveBeenCalledTimes(1);

    flush();
    expect(measure).toHaveBeenCalledTimes(1);

    // After the frame runs, the next scroll checks containment again.
    scroll(scroller as never);
    expect(containsSpy).toHaveBeenCalledTimes(2);
  });

  it("measures on resize and stops listening once the last element leaves", () => {
    const { register, flush, frames, window, scroll, document } = setup();
    const measure = vi.fn();
    const stop = register(new FakeNode() as never, measure);
    window.dispatchEvent(new Event("resize"));
    flush();
    expect(measure).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event("resize"));
    scroll(document);
    expect(frames).toHaveLength(0);
  });
});
