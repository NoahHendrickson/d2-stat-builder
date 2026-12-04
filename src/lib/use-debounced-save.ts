"use client";

import { useEffect, useState } from "react";
import { useLatest } from "./use-latest";

/**
 * A debounced writer for one value. `update` schedules a write unless the value matches
 * the last one written; `flush` writes a scheduled value now. A change that comes back
 * to the saved value cancels the scheduled write, so `flush` never writes a stale one.
 */
export function createDebouncedSaver<T>(
  save: (value: T) => void,
  { delay = 300, saved = null as string | null } = {},
) {
  let last = saved;
  let pending: { timer: ReturnType<typeof setTimeout>; write: () => void } | null = null;
  const cancel = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };
  return {
    update(value: T, serialized = JSON.stringify(value)) {
      cancel();
      if (serialized === last) return;
      const write = () => {
        pending = null;
        last = serialized;
        save(value);
      };
      pending = { timer: setTimeout(write, delay), write };
    },
    flush() {
      if (!pending) return;
      clearTimeout(pending.timer);
      pending.write();
    },
  };
}

/**
 * Persist `value` debounced, compared by its JSON. A change made inside the debounce
 * window is still written when the component unmounts, its `<Activity>` hides, or the
 * page goes away (tab close, navigation). With `skipInitial`, the first render's value
 * counts as already saved, so mounting or revisiting writes nothing.
 */
export function useDebouncedSave<T>(
  value: T,
  save: (value: T) => void,
  { skipInitial = true, delay = 300 }: { skipInitial?: boolean; delay?: number } = {},
) {
  const serialized = JSON.stringify(value);
  const latest = useLatest({ value, save });
  const [saver] = useState(() =>
    createDebouncedSaver<T>((v) => latest.current.save(v), {
      delay,
      saved: skipInitial ? serialized : null,
    }),
  );

  useEffect(() => {
    saver.update(latest.current.value, serialized);
  }, [saver, latest, serialized]);

  useEffect(() => {
    const flush = () => saver.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [saver]);
}
