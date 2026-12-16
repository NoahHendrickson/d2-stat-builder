import { describe, expect, test } from "vitest";
import { luminanceToWhiteAlpha, pixelsMatchExact } from "./tile-overlays";

describe("luminanceToWhiteAlpha", () => {
  test("turns opaque black strip pixels transparent and white glyph pixels opaque white", () => {
    const data = new Uint8ClampedArray([
      0, 0, 0, 255, // black strip -> transparent
      255, 255, 255, 255, // white glyph -> opaque white
      0, 0, 0, 0, // transparent -> transparent
    ]);
    luminanceToWhiteAlpha(data);
    expect([...data]).toEqual([
      255, 255, 255, 0,
      255, 255, 255, 255,
      255, 255, 255, 0,
    ]);
  });

  test("applies Rec.709 luminance scaled by source alpha", () => {
    // Pure green (0, 200, 0) at 50% alpha (128/255):
    // lum = round(0.7152 * 200 * (128 / 255)) = round(71.80) = 72
    const data = new Uint8ClampedArray([
      0, 200, 0, 128,
      128, 128, 128, 255, // mid-grey opaque -> alpha 128
    ]);
    luminanceToWhiteAlpha(data);
    expect([...data]).toEqual([
      255, 255, 255, 72,
      255, 255, 255, 128,
    ]);
  });
});

describe("pixelsMatchExact", () => {
  test("returns true only when every channel matches identically", () => {
    const expected = [17, 133, 211, 255, 0, 0, 0, 0];
    expect(pixelsMatchExact(new Uint8ClampedArray(expected), expected)).toBe(true);
    // Tampered / noisy pixel (e.g. Firefox resistFingerprinting) must fail.
    expect(pixelsMatchExact(new Uint8ClampedArray([18, 133, 211, 255, 0, 0, 0, 0]), expected)).toBe(false);
    // All-white blank readback must fail.
    expect(pixelsMatchExact(new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]), expected)).toBe(false);
  });
});
