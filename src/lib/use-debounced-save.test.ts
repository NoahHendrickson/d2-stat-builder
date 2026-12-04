import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDebouncedSaver } from "./use-debounced-save";

describe("createDebouncedSaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("writes the last value once the delay passes", () => {
    const save = vi.fn();
    const saver = createDebouncedSaver<number>(save, { saved: "1" });
    saver.update(2);
    saver.update(3);
    vi.advanceTimersByTime(300);
    expect(save.mock.calls).toEqual([[3]]);
  });

  it("skips a value equal to the saved one", () => {
    const save = vi.fn();
    const saver = createDebouncedSaver<number>(save, { saved: "1" });
    saver.update(1);
    saver.flush();
    vi.advanceTimersByTime(300);
    expect(save).not.toHaveBeenCalled();
  });

  it("drops a scheduled write when the value returns to the saved one", () => {
    const save = vi.fn();
    const saver = createDebouncedSaver<number>(save, { saved: "1" });
    saver.update(2);
    saver.update(1);
    saver.flush();
    vi.advanceTimersByTime(300);
    expect(save).not.toHaveBeenCalled();
  });

  it("flush writes a scheduled value now, once", () => {
    const save = vi.fn();
    const saver = createDebouncedSaver<number>(save);
    saver.update(5);
    saver.flush();
    saver.flush();
    vi.advanceTimersByTime(300);
    expect(save.mock.calls).toEqual([[5]]);
  });
});
