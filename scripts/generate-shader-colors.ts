// Regenerate src/lib/loadouts/shader-colors.json: each shader's colors, read from its icon
// (Bungie's data has none; see src/lib/loadouts/shader-colors.ts). Run after a release adds
// shaders: node_modules/.bin/tsx scripts/generate-shader-colors.ts (sharp comes with Next).
import { loadEnvConfig } from "@next/env";
import { resolve } from "node:path";
import sharp from "sharp";
import { getDestinyManifest, getDestinyManifestSlice } from "bungie-api-ts/destiny2";
import { createHttpClient } from "../src/lib/weapons/manifest";
import { colorTags } from "../src/lib/loadouts/shader-colors";
import { writeFileAtomic } from "./write-file-atomic";

const SIZE = 32;
const DEFAULT_SHADER = 4248210736;
const CONCURRENCY = 12;

async function main() {
  loadEnvConfig(process.cwd());
  const apiKey = process.env.NEXT_PUBLIC_BUNGIE_API_KEY || process.env.BUNGIE_API_KEY;
  if (!apiKey) throw new Error("Set NEXT_PUBLIC_BUNGIE_API_KEY in .env.local.");
  const http = createHttpClient(apiKey);
  console.log("Downloading the item definitions…");
  const manifest = await getDestinyManifest(http);
  const { DestinyInventoryItemDefinition: items } = await getDestinyManifestSlice(http, {
    destinyManifest: manifest.Response,
    tableNames: ["DestinyInventoryItemDefinition"],
    language: "en",
  });
  const shaders = Object.values(items).filter(
    (d) =>
      d.plug?.plugCategoryIdentifier === "shader" &&
      d.hash !== DEFAULT_SHADER &&
      !d.redacted &&
      d.displayProperties?.icon,
  );
  console.log(`Reading ${shaders.length} shader icons…`);
  const out: Record<number, string> = {};
  const queue = [...shaders];
  const work = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const res = await fetch(`https://www.bungie.net${s.displayProperties.icon}`);
      if (!res.ok) continue;
      const { data } = await sharp(Buffer.from(await res.arrayBuffer()))
        .resize(SIZE, SIZE)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const tags = colorTags(new Uint8Array(data), SIZE);
      if (tags.length > 0) out[s.hash] = tags.join(",");
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  if (Object.keys(out).length < 100) throw new Error("Too few shaders read; the previous table is kept.");
  const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => Number(a) - Number(b)));
  await writeFileAtomic(resolve("src/lib/loadouts/shader-colors.json"), `${JSON.stringify(sorted, null, 0)}\n`);
  console.log(`Tagged ${Object.keys(out).length} shaders from manifest ${manifest.Response.version}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Shader color generation failed.");
  process.exitCode = 1;
});
