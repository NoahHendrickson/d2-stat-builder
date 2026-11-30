import { describe, expect, test } from "vitest";
import { colorTags, colorWord, colorsForPrefix, pixelColor, shaderMatches } from "./shader-colors";
import table from "./shader-colors.json";

describe("pixelColor", () => {
  test.each([
    [[255, 105, 180], "pink"],
    [[220, 20, 30], "red"],
    [[255, 140, 0], "orange"],
    [[250, 230, 40], "yellow"],
    [[180, 150, 70], "gold"],
    [[100, 60, 20], "brown"],
    [[30, 160, 60], "green"],
    [[20, 180, 180], "teal"],
    [[30, 80, 220], "blue"],
    [[110, 40, 170], "purple"],
    [[245, 245, 245], "white"],
    [[128, 128, 128], "gray"],
    [[10, 10, 12], "black"],
  ] as const)("%j is %s", ([r, g, b], color) => {
    expect(pixelColor(r, g, b)).toBe(color);
  });
});

test("colorTags: the colors covering enough of the icon, most first, border skipped", () => {
  const size = 10;
  const rgb = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    const x = i % size;
    // Left 3 columns pink, the rest blue; a red border that must not count.
    const [r, g, b] = x === 0 || x === size - 1 || i < size || i >= size * (size - 1) ? [220, 20, 30] : x < 3 ? [255, 105, 180] : [30, 80, 220];
    rgb.set([r, g, b], i * 3);
  }
  expect(colorTags(rgb, size)).toEqual(["blue", "pink"]);
});

test("color words and their synonyms", () => {
  expect(colorWord("Pink")).toBe("pink");
  expect(colorWord("grey")).toBe("gray");
  expect(colorWord("magenta")).toBe("pink");
  expect(colorWord("keepsake")).toBeUndefined();
});

test("shaderMatches: every word must match the name or a color the shader shows", () => {
  const [hash, colors] = Object.entries(table as Record<string, string>).find(([, c]) => c.split(",").length >= 2)!;
  const [first, second] = colors.split(",");
  expect(shaderMatches(Number(hash), "Some Shader", first)).toBe(true);
  expect(shaderMatches(Number(hash), "Some Shader", `${first} ${second}`)).toBe(true);
  expect(shaderMatches(Number(hash), "Some Shader", "some")).toBe(true);
  expect(shaderMatches(Number(hash), "Some Shader", `some ${first}`)).toBe(true);
  expect(shaderMatches(Number(hash), "Some Shader", "nothing")).toBe(false);
  // An unknown shader matches by name only.
  expect(shaderMatches(1, "Rose Gold", "rose")).toBe(true);
  expect(shaderMatches(1, "Plain", "pink")).toBe(false);
});

test("the generated table covers the shaders", () => {
  expect(Object.keys(table).length).toBeGreaterThan(500);
});

test("a color word being typed already matches: pin is pink, gree is green, gr is green or gray", () => {
  expect(colorsForPrefix("pin")).toEqual(["pink"]);
  expect(colorsForPrefix("gree")).toEqual(["green"]);
  expect(colorsForPrefix("gr")).toEqual(expect.arrayContaining(["green", "gray"]));
  expect(colorsForPrefix("mag")).toEqual(["pink"]);
  expect(colorsForPrefix("")).toEqual([]);
  expect(colorsForPrefix("xyz")).toEqual([]);
  const [hash, colors] = Object.entries(table as Record<string, string>)[0];
  const first = colors.split(",")[0];
  expect(shaderMatches(Number(hash), "Some Shader", first.slice(0, 3))).toBe(true);
});
