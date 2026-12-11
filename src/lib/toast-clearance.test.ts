import { describe, expect, test } from "vitest";
import { toastLiftPx } from "./toast-clearance";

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
