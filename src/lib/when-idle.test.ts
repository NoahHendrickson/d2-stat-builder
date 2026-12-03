import { describe, expect, it } from "vitest";
import { createIdleQueue } from "@/lib/when-idle";

describe("createIdleQueue", () => {
  it("runs tasks in order and settles each with its result", async () => {
    const queue = createIdleQueue();
    const ran: number[] = [];
    const results = await Promise.all(
      [1, 2, 3].map((n) => queue.run(() => (ran.push(n), n * 10))),
    );
    expect(ran).toEqual([1, 2, 3]);
    expect(results).toEqual([10, 20, 30]);
  });

  it("rejects a throwing task and keeps running the rest", async () => {
    const queue = createIdleQueue();
    const failed = queue.run(() => {
      throw new Error("boom");
    });
    const next = queue.run(() => "after");
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("after");
    // A task queued after the failure has drained still runs.
    await expect(queue.run(() => "later")).resolves.toBe("later");
  });

  it("splits a long run of tasks across slices", async () => {
    const queue = createIdleQueue({ sliceMs: 1 });
    let ran = 0;
    const slow = () => {
      const end = performance.now() + 2;
      while (performance.now() < end);
      ran++;
    };
    const all = Promise.all(Array.from({ length: 5 }, () => queue.run(slow)));
    expect(ran).toBe(0);
    // The first slice is over budget after one task; the rest wait for later slices.
    await new Promise((r) => setTimeout(r, 0));
    expect(ran).toBe(1);
    await all;
    expect(ran).toBe(5);
  });
});
