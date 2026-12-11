import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOfflineGlyphs } from "./glyphs.ts";

const require = createRequire(import.meta.url);
const target = new URL("../../ui/vendor/", import.meta.url);
await mkdir(target, { recursive: true });

const VENDOR_FILES: ReadonlyArray<readonly [pkg: string, file: string, output: string]> = [
  ["maplibre-gl", "dist/maplibre-gl.mjs", "maplibre-gl.mjs"],
  ["maplibre-gl", "dist/maplibre-gl-worker.mjs", "maplibre-gl-worker.mjs"],
  ["maplibre-gl", "dist/maplibre-gl.css", "maplibre-gl.css"],
  ["maplibre-gl", "LICENSE.txt", "MapLibre-LICENSE.txt"],
  ["pmtiles", "dist/pmtiles.js", "pmtiles.js"],
  ["@fontsource/noto-sans", "LICENSE", "NotoSans-LICENSE.txt"],
];

for (const [pkg, file, output] of VENDOR_FILES) {
  const base = dirname(require.resolve(`${pkg}/package.json`));
  await copyFile(join(base, file), new URL(output, target));
}

const notoBase = dirname(require.resolve("@fontsource/noto-sans/package.json"));
const glyphsRoot = fileURLToPath(new URL("./glyphs/", target));
await buildOfflineGlyphs(notoBase, glyphsRoot);
