import { copyFile, mkdir } from "node:fs/promises";

await mkdir("ui/vendor", { recursive: true });
for (const [from, to] of [
  ["maplibre-gl/dist/maplibre-gl.mjs", "maplibre-gl.mjs"],
  ["maplibre-gl/dist/maplibre-gl-worker.mjs", "maplibre-gl-worker.mjs"],
  ["maplibre-gl/dist/maplibre-gl.css", "maplibre-gl.css"],
  ["pmtiles/dist/pmtiles.js", "pmtiles.js"],
  ["maplibre-gl/LICENSE.txt", "MapLibre-LICENSE.txt"],
]) {
  await copyFile(`node_modules/${from}`, `ui/vendor/${to}`);
}
