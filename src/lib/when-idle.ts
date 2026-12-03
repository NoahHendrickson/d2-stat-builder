/**
 * Run `fn` once the main thread is idle, or after `timeoutMs` at the latest, so warm-up
 * work (prefetches, chunk imports) doesn't compete with the screen being loaded. Safari
 * has no requestIdleCallback; there it waits `fallbackMs` instead. Returns a cancel.
 */
export function whenIdle(
  fn: (deadline?: IdleDeadline) => void,
  timeoutMs = 2000,
  fallbackMs = 200,
): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(fn, { timeout: timeoutMs });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(fn, fallbackMs);
  return () => clearTimeout(id);
}

export interface IdleQueue {
  /** Queues `fn` and settles with its result, or its error, once it has run. */
  run<T>(fn: () => T): Promise<T>;
}

/**
 * Short main-thread tasks run in idle time, up to `sliceMs` of them at a stretch, so a
 * burst of them doesn't pile into long frames. When the browser never goes idle, the
 * `timeoutMs` deadline still runs a full slice, so the queue keeps draining.
 */
export function createIdleQueue({ sliceMs = 8, timeoutMs = 500 } = {}): IdleQueue {
  const tasks: (() => void)[] = [];
  let scheduled = false;

  const drain = (deadline?: IdleDeadline) => {
    const until = performance.now() + sliceMs;
    try {
      do tasks.shift()!();
      while (
        tasks.length > 0 &&
        performance.now() < until &&
        (!deadline || deadline.didTimeout || deadline.timeRemaining() > 2)
      );
    } finally {
      scheduled = false;
      schedule();
    }
  };

  function schedule() {
    if (scheduled || tasks.length === 0) return;
    scheduled = true;
    whenIdle(drain, timeoutMs, 0);
  }

  return {
    run<T>(fn: () => T) {
      return new Promise<T>((resolve, reject) => {
        tasks.push(() => {
          try {
            resolve(fn());
          } catch (err) {
            reject(err);
          }
        });
        schedule();
      });
    },
  };
}
