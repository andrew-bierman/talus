import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const target = new URL("../../ui/vendor/", import.meta.url);
await mkdir(target, { recursive: true });
for (const [pkg, file, output] of [
  ["maplibre-gl", "dist/maplibre-gl.mjs", "maplibre-gl.mjs"],
  ["maplibre-gl", "dist/maplibre-gl-worker.mjs", "maplibre-gl-worker.mjs"],
  ["maplibre-gl", "dist/maplibre-gl.css", "maplibre-gl.css"],
  ["maplibre-gl", "LICENSE.txt", "MapLibre-LICENSE.txt"],
  ["pmtiles", "dist/pmtiles.js", "pmtiles.js"],
]) {
  const base = dirname(require.resolve(pkg + "/package.json"));
  await copyFile(join(base, file), new URL(output, target));
}
