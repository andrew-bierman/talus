import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupCachedBinary,
  ensureTalusBinary,
  getFreePort,
  makeWorkDir,
  REPO_ROOT,
  resolveSafeTmpBase,
  rmWorkDir,
  runCommandChecked,
  startHeadlessBrowser,
  writeSyntheticPMTiles,
  type HeadlessBrowserCluster,
  type TalusServerInstance,
} from "./harness";

interface GlobalRegionFixtureSpec {
  hemisphere: "NW" | "NE" | "SW" | "SE";
  slug: string;
  titlePrefix: string;
  shortMatch: RegExp;
  bounds: [number, number, number, number];
  expectedHudPattern: RegExp;
  places: Array<{ name: string; lon: number; lat: number; props: Record<string, string> }>;
}

const FOUR_HEMISPHERE_REGIONS: GlobalRegionFixtureSpec[] = [
  {
    hemisphere: "NW",
    slug: "olympic-peninsula-wa",
    titlePrefix: "Olympic Peninsula, WA",
    shortMatch: /Olympic/i,
    bounds: [-124.30, 47.60, -123.30, 48.20],
    expectedHudPattern: /\d+\.\d+°\s*N\s+\d+\.\d+°\s*W/,
    places: [
      { name: "Hurricane Ridge", lon: -123.4986, lat: 47.9691, props: { natural: "ridge" } },
      { name: "Hoh Rain Forest Visitor Center", lon: -123.9348, lat: 47.8609, props: { tourism: "information" } },
      { name: "Mount Olympus", lon: -123.7111, lat: 47.7998, props: { natural: "peak" } },
    ],
  },
  {
    hemisphere: "NE",
    slug: "chamonix-mont-blanc-fr",
    titlePrefix: "Chamonix & Mont Blanc, FR",
    shortMatch: /Chamonix/i,
    bounds: [6.70, 45.80, 7.05, 46.05],
    expectedHudPattern: /\d+\.\d+°\s*N\s+\d+\.\d+°\s*E/,
    places: [
      { name: "Chamonix-Mont-Blanc", lon: 6.8694, lat: 45.9237, props: { place: "town" } },
      { name: "Aiguille du Midi", lon: 6.8874, lat: 45.8789, props: { natural: "peak" } },
      { name: "Col du Bonhomme Refuge", lon: 6.7218, lat: 45.8152, props: { tourism: "alpine_hut" } },
    ],
  },
  {
    hemisphere: "SW",
    slug: "el-chalten-fitz-roy-ar",
    titlePrefix: "El Chaltén & Fitz Roy, AR",
    shortMatch: /Chalt[eé]n/i,
    bounds: [-73.15, -49.45, -72.75, -49.15],
    expectedHudPattern: /\d+\.\d+°\s*S\s+\d+\.\d+°\s*W/,
    places: [
      { name: "El Chaltén", lon: -72.8863, lat: -49.3315, props: { place: "village" } },
      { name: "Cerro Fitz Roy", lon: -73.0432, lat: -49.2713, props: { natural: "peak" } },
      { name: "Laguna de los Tres Camp", lon: -72.9904, lat: -49.2812, props: { tourism: "camp_site" } },
    ],
  },
  {
    hemisphere: "SE",
    slug: "queenstown-southern-alps-nz",
    titlePrefix: "Queenstown & Southern Alps, NZ",
    shortMatch: /Queenstown/i,
    bounds: [168.35, -45.25, 169.10, -44.80],
    expectedHudPattern: /\d+\.\d+°\s*S\s+\d+\.\d+°\s*E/,
    places: [
      { name: "Queenstown", lon: 168.6626, lat: -45.0312, props: { place: "town" } },
      { name: "The Remarkables", lon: 168.8140, lat: -45.0550, props: { natural: "peak" } },
      { name: "Coronet Peak Saddle", lon: 168.7361, lat: -44.9269, props: { natural: "saddle" } },
      { name: "Skippers Canyon Track", lon: 168.6852, lat: -44.8475, props: { highway: "track" } },
    ],
  },
];

const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Uint8Array.from(bytes);
}

function encodeMvtLayer(name: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const lenVar = encodeVarint(nameBytes.length);
  const inner = new Uint8Array(3 + lenVar.length + nameBytes.length);
  inner.set([0x78, 0x02, 0x0a], 0);
  inner.set(lenVar, 3);
  inner.set(nameBytes, 3 + lenVar.length);
  const outerLen = encodeVarint(inner.length);
  const out = new Uint8Array(1 + outerLen.length + inner.length);
  out[0] = 0x1a;
  out.set(outerLen, 1);
  out.set(inner, 1 + outerLen.length);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function assertZeroLeadvilleFiles(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    assert.equal(
      /leadville/i.test(entry.name),
      false,
      `Found forbidden Leadville path inside global-only fixture directory: ${full}`,
    );
    if (entry.isDirectory()) {
      assertZeroLeadvilleFiles(full);
    } else if (entry.name.endsWith(".json") || entry.name.endsWith(".geojson")) {
      const text = new TextDecoder().decode(Bun.file(full).size > 0 ? readFileSyncSafe(full) : new Uint8Array());
      assert.equal(
        /leadville/i.test(text),
        false,
        `Found forbidden Leadville string inside global-only manifest ${full}`,
      );
    }
  }
}

function readFileSyncSafe(path: string): Uint8Array {
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  return new Uint8Array(readFileSync(path));
}

async function startGlobalFourHemisphereServer(): Promise<
  TalusServerInstance & { basemapIDBySlug: Record<string, string> }
> {
  const talusBin = ensureTalusBinary();
  const workDir = makeWorkDir("global-srv-");
  const libraryDir = join(workDir, "library");
  const stateDir = join(workDir, "state");
  const packsRoot = join(stateDir, "packs");
  mkdirSync(libraryDir, { recursive: true });
  mkdirSync(packsRoot, { recursive: true });

  const basemapIDBySlug: Record<string, string> = {};

  for (const spec of FOUR_HEMISPHERE_REGIONS) {
    const scratch = join(workDir, `scratch-${spec.slug}`);
    mkdirSync(scratch, { recursive: true });

    const basemapPM = join(scratch, "basemap.pmtiles");
    const slugMarker = new Uint8Array(gzipSync(Buffer.from(spec.slug, "utf8")));
    writeSyntheticPMTiles(basemapPM, {
      tileType: 1,
      tileBytes: concatBytes(
        encodeMvtLayer("earth"),
        encodeMvtLayer("roads"),
        encodeMvtLayer("places"),
        slugMarker,
        new Uint8Array(1536),
      ),
      bounds: spec.bounds,
      metadata: {
        name: `${spec.titlePrefix} Basemap`,
        vector_layers: [{ id: "earth" }, { id: "roads" }, { id: "places" }],
      },
    });

    const terrainPM = join(scratch, "hillshade.pmtiles");
    writeSyntheticPMTiles(terrainPM, {
      tileType: 2,
      tileBytes: PNG_1X1,
      bounds: spec.bounds,
      metadata: { name: `${spec.titlePrefix} Hillshade`, region: spec.slug, type: "overlay" },
    });

    const [w, s, e, n] = spec.bounds;
    const cx = (w + e) / 2;
    const cy = (s + n) / 2;
    const trailsGeo = join(scratch, "trails.geojson");
    writeFileSync(
      trailsGeo,
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { NAME: `${spec.titlePrefix} Alpine Track`, hemisphere: spec.hemisphere },
            geometry: {
              type: "LineString",
              coordinates: [
                [Number((cx - 0.08).toFixed(5)), Number((cy - 0.05).toFixed(5))],
                [Number((cx + 0.08).toFixed(5)), Number((cy + 0.05).toFixed(5))],
              ],
            },
          },
        ],
      }),
    );

    const basemapImport = runCommandChecked([
      talusBin,
      "import",
      "-library",
      libraryDir,
      "-title",
      `${spec.titlePrefix} Basemap`,
      "-role",
      "basemap",
      "-vintage",
      "2026-12-10",
      "-source",
      "https://build.protomaps.com/20261130.pmtiles",
      "-license",
      "ODbL-1.0",
      "-attribution",
      "© OpenStreetMap contributors · Protomaps",
      basemapPM,
    ]);
    const basemapID = basemapImport.stdout.trim().split(/\s+/)[0];
    assert.ok(basemapID && /^[0-9a-f]{64}$/.test(basemapID), `Expected 64-hex basemap ID for ${spec.slug}`);
    basemapIDBySlug[spec.slug] = basemapID;

    runCommandChecked([
      talusBin,
      "import",
      "-library",
      libraryDir,
      "-title",
      `${spec.titlePrefix} Hillshade`,
      "-role",
      "terrain",
      "-vintage",
      "2026-12-10",
      "-source",
      "https://registry.opendata.aws/terrain-tiles",
      "-license",
      "ODbL-1.0 / Public Domain",
      "-attribution",
      "OpenStreetMap & Mapzen Terrain",
      terrainPM,
    ]);

    runCommandChecked([
      talusBin,
      "import",
      "-library",
      libraryDir,
      "-title",
      `${spec.titlePrefix} Overlay`,
      "-role",
      "overlay",
      "-vintage",
      "2026-12-10",
      "-source",
      "https://planet.openstreetmap.org",
      "-license",
      "ODbL-1.0",
      "-attribution",
      "© OpenStreetMap contributors",
      trailsGeo,
    ]);

    const placesGeo = join(scratch, "places.geojson");
    writeFileSync(
      placesGeo,
      JSON.stringify({
        type: "FeatureCollection",
        features: spec.places.map(p => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [p.lon, p.lat] },
          properties: { name: p.name, ...p.props },
        })),
      }),
    );

    const regionPackOut = join(packsRoot, spec.slug);
    runCommandChecked([
      talusBin,
      "pack",
      "build",
      "-library",
      libraryDir,
      "-archive",
      basemapID,
      "-places",
      placesGeo,
      "-out",
      regionPackOut,
      "-source",
      "https://planet.openstreetmap.org",
      "-license",
      "ODbL-1.0",
      "-attribution",
      "© OpenStreetMap contributors",
    ]);

    rmSync(scratch, { recursive: true, force: true });
  }

  // Verify the entire 4-hemisphere library passes `./talus verify` and contains ZERO Leadville files.
  runCommandChecked([talusBin, "verify", "-library", libraryDir]);

  // Serve Queenstown (SE hemisphere: +168° E, -45° S) as the primary default pack, with all 4 hemisphere packs in state/packs/.
  const defaultPackDir = join(workDir, "default-queenstown-pack");
  cpSync(join(packsRoot, "queenstown-southern-alps-nz"), defaultPackDir, { recursive: true });

  assertZeroLeadvilleFiles(workDir);

  const port = await getFreePort();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DISPLAY" && k !== "WAYLAND_DISPLAY") env[k] = v;
  }
  env.TMPDIR = resolveSafeTmpBase();
  delete env.TALUS_OPERATOR_TOKEN;
  delete env.TALUS_ROUTING_URL;
  delete env.TALUS_OLLAMA_URL;
  delete env.TALUS_OLLAMA_MODEL;

  const proc = Bun.spawn(
    [
      talusBin,
      "serve",
      "-library",
      libraryDir,
      "-state",
      stateDir,
      "-pack",
      defaultPackDir,
      "-listen",
      `127.0.0.1:${port}`,
    ],
    {
      cwd: REPO_ROOT,
      env,
      stdout: "ignore",
      stderr: "pipe",
    },
  );

  const origin = `http://127.0.0.1:${port}`;
  const baseURL = `${origin}/`;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Waiting for listener bind.
    }
    await Bun.sleep(60);
  }
  if (!ready) {
    proc.kill();
    const stderr = await new Response(proc.stderr).text();
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(`talus serve failed readiness check on ${origin}: ${stderr}`);
  }

  return {
    baseURL,
    origin,
    libraryDir,
    packDir: defaultPackDir,
    stateDir,
    operatorToken: "",
    talusBin,
    basemapIDBySlug,
    async stop() {
      try {
        proc.kill();
        await proc.exited;
      } catch {
        // Already exited.
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  };
}

let browser: HeadlessBrowserCluster;

beforeAll(async () => {
  ensureTalusBinary();
  browser = await startHeadlessBrowser();
}, 60000);

afterAll(async () => {
  if (browser) await browser.stop();
  cleanupCachedBinary();
}, 30000);

describe("Global four-hemisphere zero-Leadville end-to-end proof", () => {
  test(
    "operates across NW, NE, SW, and SE hemispheres with zero Leadville data mounted",
    async () => {
      const server = await startGlobalFourHemisphereServer();
      const page = await browser.openPage({ width: 1440, height: 900 });
      const cliScratch = makeWorkDir("global-cli-");

      try {
        // 1. Confirm /api/library and /api/packs contain all 4 global regions and ZERO Leadville entries.
        const libBody = (await (await fetch(`${server.origin}/api/library`)).json()) as {
          entries: Array<{ id: string; title: string; bounds: [number, number, number, number] }>;
        };
        const packsBody = (await (await fetch(`${server.origin}/api/packs`)).json()) as {
          packs: Array<{ id: string; name: string; bounds: [number, number, number, number] }>;
        };
        assert.equal(libBody.entries.length, 12, "Expected 12 global archives (3 layers x 4 hemispheres)");
        assert.equal(
          /leadville/i.test(JSON.stringify(libBody.entries)),
          false,
          "Mounted /api/library must contain zero Leadville entries",
        );
        assert.equal(
          /leadville/i.test(JSON.stringify(packsBody.packs)),
          false,
          "Mounted /api/packs must contain zero Leadville packs",
        );

        // 2. Boot WAN-blocked Chromium and verify initial map center lands on the mounted global region (never Leadville 39.25, -106.29).
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        const initialCenter = await page.evaluate<{ lng: number; lat: number }>(
          "(() => { const c = window.testMap.getCenter(); return { lng: c.lng, lat: c.lat }; })()",
        );
        const distFromLeadville = Math.hypot(initialCenter.lng - -106.2925, initialCenter.lat - 39.2508);
        assert.ok(
          distFromLeadville > 15,
          `Initial map center must NOT fall back to Leadville (-106.2925, 39.2508); got ${JSON.stringify(initialCenter)}`,
        );
        const matchesMountedGlobalRegion = FOUR_HEMISPHERE_REGIONS.some(
          r =>
            initialCenter.lng >= r.bounds[0] - 0.5 &&
            initialCenter.lng <= r.bounds[2] + 0.5 &&
            initialCenter.lat >= r.bounds[1] - 0.5 &&
            initialCenter.lat <= r.bounds[3] + 0.5,
        );
        assert.equal(
          matchesMountedGlobalRegion,
          true,
          `Initial map center ${JSON.stringify(initialCenter)} must lie inside one of the 4 mounted global regions`,
        );

        // 3. Switch across ALL 4 hemispheres via Region Quick-Jump and verify camera bounds + N/S & E/W HUD labels.
        for (const region of FOUR_HEMISPHERE_REGIONS) {
          const basemapID = server.basemapIDBySlug[region.slug];
          assert.ok(basemapID, `Missing basemap ID for ${region.slug}`);

          const popoverHidden = await page.evaluate<boolean>(
            'document.querySelector("#region-popover")?.hidden ?? true',
          );
          if (popoverHidden) {
            await page.click("#region-popover-toggle");
            await page.until('document.querySelector("#region-popover")?.hidden === false', "region popover open");
          }

          await page.click(`#region-switcher [data-region-jump="${basemapID}"]`);
          await page.until(
            `(() => {
              const c = window.testMap?.getCenter();
              if (!c) return false;
              return (
                c.lng >= ${region.bounds[0] - 0.5} &&
                c.lng <= ${region.bounds[2] + 0.5} &&
                c.lat >= ${region.bounds[1] - 0.5} &&
                c.lat <= ${region.bounds[3] + 0.5} &&
                document.querySelector("#credit")?.hidden === false
              );
            })()`,
            `camera jumped to ${region.hemisphere} (${region.slug})`,
            20000,
          );

          await page.until(
            `(() => {
              const text = document.querySelector("#hud-coords")?.textContent ?? "";
              return ${region.expectedHudPattern.toString()}.test(text);
            })()`,
            `HUD cardinal N/S & E/W readout for ${region.hemisphere} (${region.slug})`,
            10000,
          );

          const hudText = await page.evaluate<string>('document.querySelector("#hud-coords")?.textContent ?? ""');
          assert.match(
            hudText,
            region.expectedHudPattern,
            `Expected ${region.hemisphere} HUD format ${region.expectedHudPattern}, got "${hudText}"`,
          );

          const activePillText = await page.evaluate<string>(
            'document.querySelector("#region-popover-toggle")?.textContent ?? ""',
          );
          assert.match(activePillText, region.shortMatch);
        }

        // 4. Exercise offline /api/search and live UI search across Eastern (NE Chamonix) and Southern+Eastern (SE Queenstown) hemispheres.
        const neApiRes = await fetch(
          `${server.origin}/api/search?${new URLSearchParams({ q: "Aiguille", pack: "chamonix-mont-blanc-fr" })}`,
        );
        assert.equal(neApiRes.status, 200);
        const neApiBody = (await neApiRes.json()) as {
          results: Array<{ name: string; longitude: number; latitude: number }>;
        };
        assert.ok(
          neApiBody.results.some(r => r.name === "Aiguille du Midi" && r.longitude > 6 && r.latitude > 45),
          `Expected NE hemisphere Aiguille du Midi in /api/search, got ${JSON.stringify(neApiBody.results)}`,
        );

        const swApiRes = await fetch(
          `${server.origin}/api/search?${new URLSearchParams({ q: "Fitz Roy", pack: "el-chalten-fitz-roy-ar" })}`,
        );
        assert.equal(swApiRes.status, 200);
        const swApiBody = (await swApiRes.json()) as {
          results: Array<{ name: string; longitude: number; latitude: number }>;
        };
        assert.ok(
          swApiBody.results.some(r => r.name === "Cerro Fitz Roy" && r.longitude < -72 && r.latitude < -49),
          `Expected SW hemisphere Cerro Fitz Roy in /api/search, got ${JSON.stringify(swApiBody.results)}`,
        );

        // We are currently mounted on SE (Queenstown, NZ) from step 3 -> run live UI search for "Remarkables".
        await page.fill("#search-input", "Remarkables");
        await page.submit("#search-form");
        await page.until(
          'Array.from(document.querySelectorAll("#search-results .search-hit")).some(el => el.textContent.includes("The Remarkables"))',
          "Southern/Eastern Hemisphere place returned in UI search",
        );
        await page.click("#search-results .search-hit");
        const pinnedCoords = await page.evaluate<[number, number]>(
          'window.testMap.getSource("field-search").getData().then(d => d.features[0]?.geometry?.coordinates ?? [0, 0])',
        );
        assert.ok(
          pinnedCoords[0] > 168 && pinnedCoords[0] < 170 && pinnedCoords[1] < -44 && pinnedCoords[1] > -46,
          `Expected SE hemisphere pin coordinates near Queenstown, got ${JSON.stringify(pinnedCoords)}`,
        );

        // 5. Slice a Southern/Eastern Hemisphere pack in Trips & Packs (using a SE-hemisphere GPX corridor in Queenstown, NZ) and verify via real CLI `./talus pack fetch | verify | find`.
        await page.click('[data-view="trips"]');
        await page.until('Boolean(document.querySelector("#pack-slice-form"))', "Trips & Packs mounted");

        const queenstownGPX = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="talus-global-e2e">
          <trk><name>Queenstown to Remarkables Saddle</name><trkseg>
            <trkpt lat="-45.0312" lon="168.6626"><ele>310</ele></trkpt>
            <trkpt lat="-45.0440" lon="168.7420"><ele>980</ele></trkpt>
            <trkpt lat="-45.0550" lon="168.8140"><ele>1640</ele></trkpt>
          </trkseg></trk>
        </gpx>`;
        await page.attachFile("#gpx-file", "queenstown-remarkables.gpx", queenstownGPX, "application/gpx+xml");
        await page.until(
          'window.testMap.getSource("field-gpx").getData().then(d => d.features.length >= 1)',
          "SE-hemisphere GPX corridor rendered on map",
        );

        await page.click('#slice-mode [data-value="corridor"]');
        await page.until(
          '/°E.*°S/.test(document.querySelector("#slice-bounds-readout")?.textContent ?? "")',
          "slice bounds readout formatted with E and S hemispheres",
        );
        await page.fill("#slice-name", "Wakatipu Remarkables Slice");
        await page.submit("#pack-slice-form");
        await page.until(
          'Array.from(document.querySelectorAll("#sliced-pack-list .pack-item strong")).some(el => el.textContent === "Wakatipu Remarkables Slice")',
          "Southern/Eastern Hemisphere sliced pack listed in Saved Packs",
        );

        const slicedManifestURL = await page.evaluate<string>(`(() => {
          const row = Array.from(document.querySelectorAll("#sliced-pack-list .pack-item"))
            .find(li => li.querySelector("strong")?.textContent === "Wakatipu Remarkables Slice");
          return row?.querySelector(".pack-manifest-link")?.getAttribute("href") ?? "";
        })()`);
        assert.match(slicedManifestURL, /^http:\/\/127\.0\.0\.1:\d+\/packs\/[^/]+\/manifest\.json$/);

        const fetchedPackDir = join(cliScratch, "wakatipu-pack");
        runCommandChecked([server.talusBin, "pack", "fetch", "-out", fetchedPackDir, slicedManifestURL]);
        assert.ok(statSync(join(fetchedPackDir, "map.pmtiles")).size > 128);
        assert.ok(statSync(join(fetchedPackDir, "search.sqlite")).size > 1024);

        runCommandChecked([server.talusBin, "pack", "verify", fetchedPackDir]);

        const findOut = runCommandChecked([server.talusBin, "pack", "find", fetchedPackDir, "Remarkables"]);
        const foundPlaces = JSON.parse(findOut.stdout) as Array<{
          name: string;
          longitude: number;
          latitude: number;
        }>;
        assert.ok(
          Array.isArray(foundPlaces) &&
            foundPlaces.some(p => p.name === "The Remarkables" && p.longitude > 168 && p.latitude < -45),
          `Expected The Remarkables in CLI pack find output, got ${findOut.stdout}`,
        );

        assertZeroLeadvilleFiles(server.libraryDir);
        assertZeroLeadvilleFiles(server.stateDir);
        assertZeroLeadvilleFiles(fetchedPackDir);

        // 6. Open Library view and verify all 4 hemisphere region groups & offline SVG CoverageMiniMap locators render cleanly.
        await page.click('[data-view="library"]');
        await page.until(
          'document.querySelectorAll("#archive-grid [data-region-group]").length === 4',
          "all 4 hemisphere region groups rendered in Library",
        );

        const libraryAudit = await page.evaluate<{
          groupTitles: string[];
          groupBoundsText: string;
          miniMaps: Array<{
            label: string;
            width: number;
            height: number;
            rectW: number;
            rectH: number;
            hasNaN: boolean;
          }>;
        }>(`(() => {
          const groups = Array.from(document.querySelectorAll("#archive-grid [data-region-group]"));
          const svgs = groups
            .map(g => g.querySelector("svg.coverage-minimap"))
            .filter(Boolean);
          return {
            groupTitles: groups.map(g => g.querySelector("strong")?.textContent?.trim() ?? ""),
            groupBoundsText: groups.map(g => g.textContent ?? "").join(" || "),
            miniMaps: svgs.map(svg => {
              const box = svg.getBoundingClientRect();
              const rect = svg.querySelector("rect:last-of-type") || svg.querySelector("rect");
              return {
                label: svg.getAttribute("aria-label") ?? "",
                width: Math.round(box.width),
                height: Math.round(box.height),
                rectW: Number(rect?.getAttribute("width") ?? "0"),
                rectH: Number(rect?.getAttribute("height") ?? "0"),
                hasNaN: /NaN|Infinity/i.test(svg.outerHTML),
              };
            }),
          };
        })()`);

        assert.equal(libraryAudit.groupTitles.length, 4);
        for (const region of FOUR_HEMISPHERE_REGIONS) {
          assert.ok(
            libraryAudit.groupTitles.some(title => region.shortMatch.test(title)),
            `Expected ${region.hemisphere} group matching ${region.shortMatch} in ${JSON.stringify(libraryAudit.groupTitles)}`,
          );
        }
        assert.equal(
          libraryAudit.groupTitles.some(title => /leadville/i.test(title)),
          false,
          "Installed region groups must contain zero Leadville titles",
        );

        // Verify all 4 hemisphere cardinal combinations appear in the Library bounds readouts.
        assert.match(libraryAudit.groupBoundsText, /124\.30°W–123\.30°W\s*·\s*47\.60°N–48\.20°N/);
        assert.match(libraryAudit.groupBoundsText, /6\.70°E–7\.05°E\s*·\s*45\.80°N–46\.05°N/);
        assert.match(libraryAudit.groupBoundsText, /73\.15°W–72\.75°W\s*·\s*49\.45°S–49\.15°S/);
        assert.match(libraryAudit.groupBoundsText, /168\.35°E–169\.10°E\s*·\s*45\.25°S–44\.80°S/);

        assert.equal(libraryAudit.miniMaps.length, 4, "Each hemisphere group must render an inline SVG CoverageMiniMap");
        for (const mm of libraryAudit.miniMaps) {
          assert.ok(mm.width >= 50 && mm.height >= 28, `CoverageMiniMap must render with non-zero dimensions: ${JSON.stringify(mm)}`);
          assert.ok(
            Number.isFinite(mm.rectW) && mm.rectW > 0 && Number.isFinite(mm.rectH) && mm.rectH > 0,
            `CoverageMiniMap bbox rect must have positive finite dimensions: ${JSON.stringify(mm)}`,
          );
          assert.equal(mm.hasNaN, false, `CoverageMiniMap SVG must not emit NaN/Infinity for ${mm.label}`);
        }

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        rmWorkDir(cliScratch);
        await page.close();
        await server.stop();
      }
    },
    120000,
  );
});
