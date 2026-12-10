import { describe, expect, it } from "vitest";
import { ownsEveryPiece } from "./owned";
import type { TheoryRecipe } from "./types";

describe("ownsEveryPiece", () => {
  const pieces = Array.from({ length: 5 }, () => ({})) as TheoryRecipe["pieces"];

  it("is true for an exact build with all five owned", () => {
    expect(ownsEveryPiece({ owned: 5, pieces })).toBe(true);
  });

  it("is false while a piece is left to farm", () => {
    expect(ownsEveryPiece({ owned: 4, pieces })).toBe(false);
    expect(ownsEveryPiece({ owned: 0, pieces })).toBe(false);
  });

  it("is false for a close build, which misses the targets", () => {
    expect(ownsEveryPiece({ owned: 5, pieces, short: [5, 0, 0, 0, 0, 0] })).toBe(false);
  });

  it("is false with no pieces", () => {
    expect(ownsEveryPiece({ owned: 0, pieces: [] })).toBe(false);
  });
});
