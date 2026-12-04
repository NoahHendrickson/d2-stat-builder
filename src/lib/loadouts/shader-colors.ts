// Search shaders by color. Bungie's shader definitions carry no color data (their dyes are
// opaque hashes), but every shader icon paints the shader's colors into its corner
// triangles and center diamond. scripts/generate-shader-colors.ts reads each icon once with
// `colorTags` and stores the result in shader-colors.json; the picker matches color words
// against it. A shader released after the last run has no tags until the script runs again.
//
// Runtime imports are relative so the module runs under vitest.
import table from "./shader-colors.json";

export const SHADER_COLORS = [
  "red",
  "orange",
  "gold",
  "yellow",
  "brown",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "white",
  "gray",
  "black",
] as const;
export type ShaderColor = (typeof SHADER_COLORS)[number];

/** Other words people type for a color. */
const SYNONYMS: Record<string, ShaderColor> = {
  grey: "gray",
  silver: "gray",
  violet: "purple",
  magenta: "pink",
  rose: "pink",
  cyan: "teal",
  turquoise: "teal",
  aqua: "teal",
  navy: "blue",
  golden: "gold",
  crimson: "red",
  scarlet: "red",
  lime: "green",
  olive: "green",
  tan: "brown",
  bronze: "brown",
  dark: "black",
  light: "white",
};

function hsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/** The color word for one pixel. */
export function pixelColor(r: number, g: number, b: number): ShaderColor {
  const [h, s, l] = hsl(r, g, b);
  if (l < 0.13) return "black";
  if (s < 0.18 || (l > 0.85 && s < 0.35)) return l > 0.78 ? "white" : l < 0.3 ? "black" : "gray";
  if ((h >= 330 || h < 15) && l > 0.62) return "pink";
  if (h >= 290 && h < 330) return l > 0.55 ? "pink" : "purple";
  if (h >= 345 || h < 15) return "red";
  if (h < 40) return l < 0.35 ? "brown" : "orange";
  if (h < 65) return l < 0.32 ? "brown" : s < 0.45 ? "gold" : "yellow";
  if (h < 160) return "green";
  if (h < 195) return "teal";
  if (h < 250) return "blue";
  return "purple";
}

/**
 * The colors an icon shows, most to least: each color that covers at least a tenth of it
 * (gray a quarter: icons have gray frames). `rgb` is `size`×`size` pixels, 3 bytes each;
 * the outer 1px border is skipped.
 */
export function colorTags(rgb: Uint8Array, size: number): ShaderColor[] {
  const counts = new Map<ShaderColor, number>();
  let total = 0;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = (y * size + x) * 3;
      const c = pixelColor(rgb[i], rgb[i + 1], rgb[i + 2]);
      counts.set(c, (counts.get(c) ?? 0) + 1);
      total++;
    }
  }
  return [...counts]
    .filter(([c, n]) => n / total >= (c === "gray" ? 0.25 : 0.1))
    .sort((a, b) => b[1] - a[1])
    .map(([c]) => c);
}

const tags = table as Record<string, string>;
let parsedTagSets: Map<number, ReadonlySet<string>> | undefined;

function tagSetFor(hash: number): ReadonlySet<string> | undefined {
  if (!parsedTagSets) {
    parsedTagSets = new Map();
    for (const [k, v] of Object.entries(tags)) {
      if (v) parsedTagSets.set(Number(k), new Set(v.split(",")));
    }
  }
  return parsedTagSets.get(hash);
}

/** The color a search word means, or undefined if it isn't one. */
export function colorWord(word: string): ShaderColor | undefined {
  const w = word.trim().toLowerCase();
  if ((SHADER_COLORS as readonly string[]).includes(w)) return w as ShaderColor;
  return SYNONYMS[w];
}

/**
 * The colors a search word could mean while it's still being typed: every color whose name
 * (or a synonym) starts with it, so "pin" is pink and "gr" is green or gray.
 */
export function colorsForPrefix(word: string): ShaderColor[] {
  const w = word.trim().toLowerCase();
  if (!w) return [];
  const out = new Set<ShaderColor>();
  for (const c of SHADER_COLORS) if (c.startsWith(w)) out.add(c);
  for (const [syn, c] of Object.entries(SYNONYMS)) if (syn.startsWith(w)) out.add(c);
  return [...out];
}

/** Does this shader show `color` (from shader-colors.json)? */
export function shaderHasColor(hash: number, color: ShaderColor): boolean {
  return tagSetFor(hash)?.has(color) ?? false;
}

/** Pre-parsed word + color-prefix list for matching many shaders against one search query. */
export function compileShaderQuery(query: string): readonly { word: string; colors: ShaderColor[] }[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({ word, colors: colorsForPrefix(word) }));
}

export function shaderMatchesCompiled(
  hash: number,
  name: string,
  terms: readonly { word: string; colors: ShaderColor[] }[],
): boolean {
  if (terms.length === 0) return true;
  const lower = name.toLowerCase();
  const colors = tagSetFor(hash);
  for (const term of terms) {
    if (lower.includes(term.word)) continue;
    if (!colors || !term.colors.some((c) => colors.has(c))) return false;
  }
  return true;
}

/**
 * Does a shader match the search? Every word must match its name, or be (the start of) a
 * color the shader shows: "pink" or "pin" finds pink shaders, "pink white" ones with both.
 */
export function shaderMatches(hash: number, name: string, query: string): boolean {
  return shaderMatchesCompiled(hash, name, compileShaderQuery(query));
}
