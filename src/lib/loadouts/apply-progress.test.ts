import { test, expect, describe } from "vitest";
import {
  applyStreamEvent,
  beginApplyProgress,
  checkingLabel,
  dismissApplyProgress,
  estimateRemainingMs,
  finishApplyProgress,
  finishKind,
  formatEta,
  getApplyProgress,
  itemStepId,
  parseApplyStreamEvent,
  patchApplyProgress,
  plugStepId,
  readNdjsonLines,
  replaceApplyPlugSteps,
  withPlugSteps,
  withReplannedSteps,
  type ApplyStep,
} from "./apply-progress";

const step = (id: string, status: ApplyStep["status"] = "pending"): ApplyStep => ({
  id,
  name: id,
  status,
});

describe("applyStreamEvent", () => {
  const items = [step(itemStepId("helm")), step(plugStepId({ itemInstanceId: "helm", socketIndex: 1, plugItemHash: 9 }))];

  test("marks an item active, then ok or fail", () => {
    const active = applyStreamEvent(items, { type: "item-start", itemInstanceId: "helm" });
    expect(active[0].status).toBe("active");
    const ok = applyStreamEvent(active, {
      type: "item",
      result: { itemInstanceId: "helm", ok: true },
    });
    expect(ok[0].status).toBe("ok");
    const fail = applyStreamEvent(active, {
      type: "item",
      result: { itemInstanceId: "helm", ok: false, message: "exotic conflict" },
    });
    expect(fail[0]).toMatchObject({ status: "fail", message: "exotic conflict" });
  });

  test("an item waiting to be equipped is staged, and stops with the rest on a cancel", () => {
    const active = applyStreamEvent(items, { type: "item-start", itemInstanceId: "helm" });
    const staged = applyStreamEvent(active, { type: "item-staged", itemInstanceId: "helm" });
    expect(staged[0].status).toBe("staged");
    expect(applyStreamEvent(staged, { type: "item-start", itemInstanceId: "helm" })[0].status).toBe("active");
    expect(applyStreamEvent(staged, { type: "cancelled" })[0].status).toBe("skipped");
  });

  test("marks a plug active, then ok", () => {
    const plug = { itemInstanceId: "helm", socketIndex: 1, plugItemHash: 9 };
    const active = applyStreamEvent(items, { type: "plug-start", plug });
    expect(active[1].status).toBe("active");
    const ok = applyStreamEvent(active, { type: "plug", result: { ...plug, ok: true } });
    expect(ok[1].status).toBe("ok");
  });

  test("error fails anything still pending or active", () => {
    const mid = applyStreamEvent(items, { type: "item-start", itemInstanceId: "helm" });
    const done = applyStreamEvent(mid, { type: "item", result: { itemInstanceId: "helm", ok: true } });
    const failed = applyStreamEvent(done, { type: "error", error: "signed out" });
    expect(failed[0].status).toBe("ok");
    expect(failed[1]).toMatchObject({ status: "fail", message: "signed out" });
  });

  test("done leaves steps unchanged", () => {
    expect(applyStreamEvent(items, { type: "done", equip: [], plugs: [] })).toBe(items);
  });
});

test("cancelled marks what hadn't finished as skipped", () => {
  const steps = [step("a", "ok"), step("b", "fail"), step("c", "active"), step("d")];
  expect(applyStreamEvent(steps, { type: "cancelled" }).map((s) => s.status)).toEqual([
    "ok",
    "fail",
    "skipped",
    "skipped",
  ]);
});

test("checkingLabel speaks only while an apply waits on reads with nothing running", () => {
  const plug = plugStepId({ itemInstanceId: "helm", socketIndex: 1, plugItemHash: 9 });
  const label = (item: ApplyStep["status"], state: Partial<Parameters<typeof checkingLabel>[0]> = {}) =>
    checkingLabel({ action: "apply", planned: false, steps: [step(itemStepId("helm"), item), step(plug)], ...state });
  expect(label("pending")).toBe("Checking your gear");
  expect(label("active")).toBeUndefined();
  expect(label("ok")).toBe("Checking your mods");
  expect(label("ok", { planned: true })).toBeUndefined();
  expect(label("pending", { action: "move" })).toBeUndefined();
  expect(label("pending", { finished: "cancelled" })).toBeUndefined();
});

describe("finishKind", () => {
  test("ok / partial / fail", () => {
    expect(finishKind([step("a", "ok"), step("b", "ok")])).toBe("ok");
    expect(finishKind([step("a", "ok"), step("b", "fail")])).toBe("partial");
    expect(finishKind([step("a", "fail"), step("b", "fail")])).toBe("fail");
  });
});

describe("readNdjsonLines", () => {
  test("yields complete lines as they arrive, including a final line without a newline", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"type":"item-start"}\n{"type":"'));
        controller.enqueue(encoder.encode('done"}\n{"type":"tail"}'));
        controller.close();
      },
    });
    const lines: string[] = [];
    for await (const line of readNdjsonLines(stream)) lines.push(line);
    expect(lines).toEqual(['{"type":"item-start"}', '{"type":"done"}', '{"type":"tail"}']);
  });
});

describe("parseApplyStreamEvent", () => {
  test("parses a known event and rejects junk", () => {
    expect(parseApplyStreamEvent('{"type":"item-start","itemInstanceId":"a"}')).toEqual({
      type: "item-start",
      itemInstanceId: "a",
    });
    expect(parseApplyStreamEvent("not json")).toBeNull();
    expect(parseApplyStreamEvent("{}")).toBeNull();
  });
});

describe("withPlugSteps", () => {
  test("swaps the plug steps for the server's, leaving equip steps alone", () => {
    const helm = step(itemStepId("helm"), "ok");
    const guess = step(plugStepId({ itemInstanceId: "helm", socketIndex: 1, plugItemHash: 9 }));
    const live = [
      step(plugStepId({ itemInstanceId: "helm", socketIndex: 0, plugItemHash: 8 }), "ok"),
      step(plugStepId({ itemInstanceId: "helm", socketIndex: 2, plugItemHash: 9 })),
    ];
    expect(withPlugSteps([helm, guess], live)).toEqual([helm, ...live]);
  });
});

test("a replan puts new steps in front of the ones still waiting, and moves back one that was knocked off", () => {
  const [done, seen, next, hidden] = [0, 1, 2, 3].map((socketIndex) =>
    step(plugStepId({ itemInstanceId: "sub", socketIndex, plugItemHash: 9 })));
  const steps = [step(itemStepId("helm"), "ok"), { ...done, status: "ok" as const }, seen, next];
  expect(withReplannedSteps(steps, [seen.id], [seen, hidden]).map((s) => s.id))
    .toEqual([steps[0].id, done.id, seen.id, hidden.id, next.id]);
  expect(withReplannedSteps([{ ...done, status: "ok" }, { ...next, status: "ok" }], [], [done]).map((s) => [s.id, s.status]))
    .toEqual([[next.id, "ok"], [done.id, "pending"]]);
});

describe("snapshot-start phase and live ETA", () => {
  test("hides ETA until plugs-planned arrives, hides it for moves, and adapts from observed plug durations", () => {
    const p1 = { itemInstanceId: "helm", socketIndex: 0, plugItemHash: 1 };
    const p2 = { itemInstanceId: "helm", socketIndex: 1, plugItemHash: 2 };
    const p3 = { itemInstanceId: "helm", socketIndex: 2, plugItemHash: 3 };
    const steps = [step(plugStepId(p1)), step(plugStepId(p2)), step(plugStepId(p3))];
    const id = beginApplyProgress({
      name: "Solar",
      action: "apply",
      planned: false,
      hasSnapshot: true,
      steps,
      notes: [],
    });
    try {
      // No ETA before `plugs-planned` replaces guessed plugs.
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(0);
      // Moves never show plug-based ETA.
      expect(estimateRemainingMs({ ...getApplyProgress()!, action: "move", planned: true })).toBe(0);

      replaceApplyPlugSteps(id, steps);
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(3 * 4000 + 1500);
      patchApplyProgress(id, { type: "plug-start", plug: p1 }, 1000);
      // Counts down during the insert, but never below what's left after it.
      expect(estimateRemainingMs(getApplyProgress()!, 2000)).toBe(3 * 4000 - 1000 + 1500);
      expect(estimateRemainingMs(getApplyProgress()!, 60_000)).toBe(2 * 4000 + 1500);
      expect(estimateRemainingMs(getApplyProgress()!, 500)).toBe(3 * 4000 + 1500);
      // One answer moves the 4 s average without replacing it.
      patchApplyProgress(id, { type: "plug", result: { ...p1, ok: true } }, 3000);
      expect(getApplyProgress()?.plugTiming).toEqual({ samples: 4, avgMs: 3500 });
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(2 * 3500 + 1500);
      // A mod skipped after its piece failed to equip is answered at once, and says nothing about speed.
      patchApplyProgress(id, { type: "plug-start", plug: p2 }, 4000);
      patchApplyProgress(id, { type: "plug", result: { ...p2, ok: false } }, 4002);
      expect(getApplyProgress()?.plugTiming).toEqual({ samples: 4, avgMs: 3500 });
      // A repair insert has no step: the save is still to come, so the time left doesn't run out.
      patchApplyProgress(id, { type: "plug-start", plug: p3 }, 4100);
      patchApplyProgress(id, { type: "plug", result: { ...p3, ok: true } }, 7600);
      patchApplyProgress(id, { type: "plug-start", plug: { ...p3, socketIndex: 9 } }, 7700);
      expect(estimateRemainingMs(getApplyProgress()!, 10_700)).toBe(1500);
      patchApplyProgress(id, { type: "snapshot-start", loadoutIndex: 2 }, 5000);
      expect(getApplyProgress()?.phase).toBe("Saving to slot 3…");
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(0);
      finishApplyProgress(id, "ok");
      expect(getApplyProgress()?.phase).toBeUndefined();
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(0);
    } finally {
      dismissApplyProgress();
    }
  });

  test("formatEta omits sub-2s noise and formats seconds and minutes", () => {
    expect(formatEta(0)).toBeNull();
    expect(formatEta(1400)).toBeNull();
    expect(formatEta(12_400)).toBe("~12s left");
    expect(formatEta(60_000)).toBe("~1m left");
    expect(formatEta(62_000)).toBe("~1m 2s left");
    expect(formatEta(75_000)).toBe("~1m 15s left");
  });
});
