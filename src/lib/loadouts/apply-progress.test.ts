import { test, expect, describe } from "vitest";
import {
  applyStreamEvent,
  beginApplyProgress,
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
  toastLiftPx,
  withPlugSteps,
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
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(3 * 1200 + 1500);
      patchApplyProgress(id, { type: "plug-start", plug: p1 }, 1000);
      patchApplyProgress(id, { type: "plug", result: { ...p1, ok: true } }, 3000);
      expect(getApplyProgress()?.plugTiming).toEqual({ samples: 1, avgMs: 2000 });
      expect(estimateRemainingMs(getApplyProgress()!)).toBe(2 * 2000 + 1500);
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
    expect(formatEta(62_000)).toBe("~1m left");
    expect(formatEta(75_000)).toBe("~1m 15s left");
  });
});

describe("toastLiftPx", () => {
  // The apply card (240px wide, bottom-left of the main column) and the centred toast column.
  const card = { left: 256, right: 496, height: 564 };

  test("a card beside the toasts leaves them where they are", () => {
    expect(toastLiftPx(card, { left: 608, right: 992 })).toBe(0);
  });

  test("a card under the toast column lifts them by its height plus the gap", () => {
    expect(toastLiftPx(card, { left: 320, right: 704 })).toBe(576);
  });

  test("a card closer than the gap still lifts them", () => {
    expect(toastLiftPx(card, { left: 500, right: 884 })).toBe(576);
    expect(toastLiftPx(card, { left: 508, right: 892 })).toBe(0);
  });

  test("a phone-width toast column always lifts", () => {
    expect(toastLiftPx({ left: 12, right: 252, height: 300 }, { left: 16, right: 374 })).toBe(312);
  });

  test("no toast column lifts to be safe", () => {
    expect(toastLiftPx(card, null)).toBe(576);
  });
});
