import { describe, expect, test, vi } from "vitest";
import { watchApplyCancel } from "./apply-cancel";

describe("watchApplyCancel", () => {
  test("returns false for both methods when no check is supplied", async () => {
    const cancel = watchApplyCancel(undefined);
    expect(await cancel.shouldStop()).toBe(false);
    expect(await cancel.confirm()).toBe(false);
  });

  test("shouldStop stays non-blocking while confirm awaits the live cancel check", async () => {
    let resolveFirst!: (v: boolean) => void;
    const check = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce(true);

    const cancel = watchApplyCancel(check, 1000);
    // Initial poll is in flight; shouldStop returns cached false immediately.
    expect(await cancel.shouldStop()).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);

    // confirm awaits the in-flight poll, then runs a fresh check and observes true.
    const confirming = cancel.confirm();
    resolveFirst(false);
    expect(await confirming).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
    expect(await cancel.shouldStop()).toBe(true);
  });
});
