import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

export const REPO_ROOT = resolve(import.meta.dir, "../..");

export function resolveSafeTmpBase(): string {
  const envTmp = (process.env.TMPDIR ?? "").trim();
  if (envTmp && envTmp !== "/tmp" && !envTmp.startsWith("/tmp/")) {
    mkdirSync(envTmp, { recursive: true });
    return envTmp;
  }
  const xdgCache = (process.env.XDG_CACHE_HOME ?? "").trim() || join(homedir(), ".cache");
  const fallback = join(xdgCache, "talus-e2e", "tmp");
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

export function makeWorkDir(prefix = "run-"): string {
  return mkdtempSync(join(resolveSafeTmpBase(), prefix));
}

export function rmWorkDir(dir: string): void {
  if (dir && existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Unable to allocate TCP port")));
        return;
      }
      const port = addr.port;
      srv.close(err => (err ? reject(err) : resolvePort(port)));
    });
  });
}

export function findBrowserBinary(): string {
  const candidates = ["google-chrome-stable", "chromium", "chromium-browser", "google-chrome"];
  for (const name of candidates) {
    const found = Bun.which(name);
    if (found) return found;
  }
  throw new Error("Headless Chromium/Chrome binary is required for tests/e2e");
}

function findPrimaryWorktree(): string | null {
  const res = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "ignore",
  });
  if (res.exitCode !== 0) return null;
  const text = new TextDecoder().decode(res.stdout);
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) {
      return line.slice("worktree ".length).trim();
    }
  }
  return null;
}

export function findSharedRepoPath(relPath: string): string | null {
  const local = join(REPO_ROOT, relPath);
  if (existsSync(local)) return local;
  const mainWT = findPrimaryWorktree();
  if (mainWT) {
    const shared = join(mainWT, relPath);
    if (existsSync(shared)) return shared;
  }
  return null;
}

export function runCommandChecked(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
): { stdout: string; stderr: string } {
  const tmpBase = resolveSafeTmpBase();
  const res = Bun.spawnSync(cmd, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: {
      ...process.env,
      TMPDIR: tmpBase,
      ...opts.env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new TextDecoder().decode(res.stdout);
  const stderr = new TextDecoder().decode(res.stderr);
  if (res.exitCode !== 0) {
    throw new Error(`Command failed (${res.exitCode}): ${cmd.join(" ")}\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
  return { stdout, stderr };
}

let cachedTalusBin: string | null = null;
let cachedBinDir: string | null = null;

export function ensureTalusBinary(): string {
  if (cachedTalusBin && existsSync(cachedTalusBin)) return cachedTalusBin;
  const existing = join(REPO_ROOT, "talus");
  const vendorReady =
    existsSync(join(REPO_ROOT, "ui/vendor/maplibre-gl.mjs")) &&
    existsSync(join(REPO_ROOT, "ui/vendor/glyphs/Noto Sans Regular/0-255.pbf")) &&
    existsSync(join(REPO_ROOT, "ui/app.js"));

  if (!vendorReady) {
    runCommandChecked(["bun", "install", "--frozen-lockfile", "--ignore-scripts"]);
    runCommandChecked(["bun", "run", "build"]);
  }
  if (existsSync(existing)) {
    cachedTalusBin = existing;
    return existing;
  }
  cachedBinDir = makeWorkDir("talus-bin-");
  const outBin = join(cachedBinDir, "talus");
  runCommandChecked(["go", "build", "-trimpath", "-o", outBin, "."], {
    env: { CGO_ENABLED: "0" },
  });
  cachedTalusBin = outBin;
  return outBin;
}

export function cleanupCachedBinary(): void {
  if (cachedBinDir && existsSync(cachedBinDir)) {
    rmSync(cachedBinDir, { recursive: true, force: true });
    cachedBinDir = null;
    cachedTalusBin = null;
  }
}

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
  const inner = new Uint8Array(2 + 1 + encodeVarint(nameBytes.length).length + nameBytes.length);
  let offset = 0;
  inner.set([0x78, 0x02, 0x0a], offset);
  offset += 3;
  const lenVar = encodeVarint(nameBytes.length);
  inner.set(lenVar, offset);
  offset += lenVar.length;
  inner.set(nameBytes, offset);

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

export function writeSyntheticPMTiles(
  outPath: string,
  opts: {
    tileType: 1 | 2 | 3;
    tileBytes: Uint8Array;
    bounds: [number, number, number, number];
    minZoom?: number;
    maxZoom?: number;
    metadata: Record<string, unknown>;
  },
): void {
  const meta = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(opts.metadata), "utf8")));
  const rawDir = concatBytes(
    encodeVarint(1),
    encodeVarint(0),
    encodeVarint(opts.tileBytes.length),
    encodeVarint(1),
    encodeVarint(0),
  );
  const rootDir = new Uint8Array(gzipSync(rawDir));

  const header = new ArrayBuffer(127);
  const bytes = new Uint8Array(header);
  const view = new DataView(header);
  bytes.set(new TextEncoder().encode("PMTiles"), 0);
  bytes[7] = 3;

  const metaOff = 127 + rootDir.length;
  const dataOff = metaOff + meta.length;
  view.setBigUint64(8, 127n, true);
  view.setBigUint64(16, BigInt(rootDir.length), true);
  view.setBigUint64(24, BigInt(metaOff), true);
  view.setBigUint64(32, BigInt(meta.length), true);
  view.setBigUint64(40, 0n, true);
  view.setBigUint64(48, 0n, true);
  view.setBigUint64(56, BigInt(dataOff), true);
  view.setBigUint64(64, BigInt(opts.tileBytes.length), true);
  view.setBigUint64(72, 1n, true);
  view.setBigUint64(80, 1n, true);
  view.setBigUint64(88, 1n, true);

  bytes[96] = 1; // clustered
  bytes[97] = 2; // internal gzip
  bytes[98] = 1; // tile uncompressed
  bytes[99] = opts.tileType;
  bytes[100] = opts.minZoom ?? 0;
  bytes[101] = opts.maxZoom ?? 14;

  const [w, s, e, n] = opts.bounds;
  view.setInt32(102, Math.round(w * 1e7), true);
  view.setInt32(106, Math.round(s * 1e7), true);
  view.setInt32(110, Math.round(e * 1e7), true);
  view.setInt32(114, Math.round(n * 1e7), true);
  bytes[118] = 11;
  view.setInt32(119, Math.round(((w + e) / 2) * 1e7), true);
  view.setInt32(123, Math.round(((s + n) / 2) * 1e7), true);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, concatBytes(bytes, rootDir, meta, opts.tileBytes));
}

const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export interface RegionalBundlePaths {
  libraryDir: string;
  packDir: string;
}

export function buildSyntheticRegionBundle(
  workDir: string,
  talusBin: string,
  spec: {
    slug: string;
    titlePrefix: string;
    bounds: [number, number, number, number];
    places: Array<{ name: string; lon: number; lat: number; props: Record<string, string> }>;
  },
): RegionalBundlePaths {
  const scratch = join(workDir, `synth-${spec.slug}`);
  const libraryDir = join(workDir, `${spec.slug}-bundle`, "library");
  const packDir = join(workDir, `${spec.slug}-bundle`, "trip-pack");
  mkdirSync(scratch, { recursive: true });
  mkdirSync(libraryDir, { recursive: true });

  const basemapPM = join(scratch, "basemap.pmtiles");
  writeSyntheticPMTiles(basemapPM, {
    tileType: 1,
    // Make basemap larger than 2 KiB so HTTP 206 partial Range resume tests have a realistic byte split.
    tileBytes: concatBytes(
      encodeMvtLayer("earth"),
      encodeMvtLayer("roads"),
      encodeMvtLayer("places"),
      new Uint8Array(2048),
    ),
    bounds: spec.bounds,
    metadata: { vector_layers: [{ id: "earth" }, { id: "roads" }, { id: "places" }] },
  });

  const terrainPM = join(scratch, "hillshade.pmtiles");
  writeSyntheticPMTiles(terrainPM, {
    tileType: 2,
    tileBytes: PNG_1X1,
    bounds: spec.bounds,
    metadata: { name: `${spec.titlePrefix} USGS 3DEP Hillshade`, type: "overlay" },
  });

  const imageryPM = join(scratch, "ortho.pmtiles");
  writeSyntheticPMTiles(imageryPM, {
    tileType: 2,
    tileBytes: PNG_1X1,
    bounds: spec.bounds,
    metadata: { name: `${spec.titlePrefix} USGS NAIP Aerial Orthoimagery`, type: "baselayer" },
  });

  const [w, s, e, n] = spec.bounds;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;

  const blmGeo = join(scratch, "blm.geojson");
  writeFileSync(
    blmGeo,
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { ADMIN_UNIT_NAME: `${spec.titlePrefix} BLM Field Office`, agency: "BLM", adm_manage: "BLM" },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [cx - 0.08, cy - 0.05],
                [cx + 0.08, cy - 0.05],
                [cx + 0.08, cy + 0.05],
                [cx - 0.08, cy + 0.05],
                [cx - 0.08, cy - 0.05],
              ],
            ],
          },
        },
      ],
    }),
  );

  const mvumGeo = join(scratch, "mvum.geojson");
  writeFileSync(
    mvumGeo,
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { ID: "110", NAME: `${spec.titlePrefix} Backcountry Road`, SEASONAL: "open" },
          geometry: {
            type: "LineString",
            coordinates: [
              [cx - 0.06, cy - 0.03],
              [cx + 0.06, cy + 0.03],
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
  assert.ok(basemapID && /^[0-9a-f]{64}$/.test(basemapID), `Expected 64-hex basemap ID, got ${basemapImport.stdout}`);

  for (const item of [
    {
      title: `${spec.titlePrefix} USGS 3DEP Hillshade`,
      role: "terrain",
      src: "https://apps.nationalmap.gov/3dep",
      lic: "Public Domain",
      attr: "USGS 3DEP",
      path: terrainPM,
    },
    {
      title: `${spec.titlePrefix} USGS Aerial Imagery`,
      role: "imagery",
      src: "https://apps.nationalmap.gov/imagery",
      lic: "Public Domain",
      attr: "USGS",
      path: imageryPM,
    },
    {
      title: `${spec.titlePrefix} BLM Surface Management`,
      role: "land-management",
      src: "https://gis.blm.gov/arcgis",
      lic: "Public Domain",
      attr: "BLM",
      path: blmGeo,
    },
    {
      title: `${spec.titlePrefix} USFS MVUM Roads`,
      role: "mvum",
      src: "https://apps.fs.usda.gov/arcx",
      lic: "Public Domain",
      attr: "USFS",
      path: mvumGeo,
    },
  ]) {
    runCommandChecked([
      talusBin,
      "import",
      "-library",
      libraryDir,
      "-title",
      item.title,
      "-role",
      item.role,
      "-vintage",
      "2026-12-10",
      "-source",
      item.src,
      "-license",
      item.lic,
      "-attribution",
      item.attr,
      item.path,
    ]);
  }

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
    packDir,
    "-source",
    "https://download.geofabrik.de/north-america/us.html",
    "-license",
    "ODbL-1.0",
    "-attribution",
    "© OpenStreetMap contributors",
  ]);

  rmSync(scratch, { recursive: true, force: true });
  return { libraryDir, packDir };
}

export function prepareIsolatedLeadvilleFixtures(workDir: string, talusBin: string): RegionalBundlePaths {
  const forceSynthetic = process.env.TALUS_E2E_SYNTHETIC === "1";
  const sharedLib = !forceSynthetic ? findSharedRepoPath(".local-tmp/pilot/field-library") : null;
  const sharedPack = !forceSynthetic ? findSharedRepoPath("reference-data/pilot/leadville-trip") : null;

  if (sharedLib && sharedPack && existsSync(join(sharedPack, "manifest.json"))) {
    const entries = readdirSync(sharedLib).filter(name => /^[0-9a-f]{64}$/.test(name));
    if (entries.length >= 3) {
      const isolatedLib = join(workDir, "leadville-library");
      cpSync(sharedLib, isolatedLib, { recursive: true });
      return { libraryDir: isolatedLib, packDir: sharedPack };
    }
  }

  return buildSyntheticRegionBundle(workDir, talusBin, {
    slug: "leadville",
    titlePrefix: "Leadville",
    bounds: [-106.55, 39.13, -106.14, 39.4],
    places: [
      { name: "Leadville", lon: -106.2925, lat: 39.2508, props: { place: "town" } },
      { name: "Leadville Ranger Station", lon: -106.289, lat: 39.2475, props: { amenity: "ranger_station" } },
      { name: "Halfmoon Campground", lon: -106.425, lat: 39.1605, props: { tourism: "campground" } },
      { name: "Mosquito Pass", lon: -106.185, lat: 39.2815, props: { natural: "saddle" } },
    ],
  });
}

export function createDeterministicAcquireStub(
  workDir: string,
  talusBin: string,
): { scriptPath: string; modeFile: string; readyFile: string } {
  const moabBundle = buildSyntheticRegionBundle(workDir, talusBin, {
    slug: "moab-se-utah",
    titlePrefix: "Moab",
    bounds: [-109.95, 38.3, -109.15, 38.9],
    places: [
      { name: "Moab", lon: -109.5498, lat: 38.5733, props: { place: "town" } },
      { name: "Delicate Arch", lon: -109.4993, lat: 38.7436, props: { natural: "arch" } },
    ],
  });
  const bundleRoot = dirname(moabBundle.libraryDir);
  const modeFile = join(workDir, "acquire.mode");
  const readyFile = join(workDir, "acquire.ready");
  writeFileSync(modeFile, "hang");

  const scriptPath = join(workDir, "stub-acquire-region.sh");
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env bash
set -euo pipefail
OUT=""
REGION=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
MODE="complete"
if [ -f ${JSON.stringify(modeFile)} ]; then
  MODE="$(cat ${JSON.stringify(modeFile)})"
fi
echo "==> [Stage 1] Extracting Protomaps basemap for $REGION"
echo "==> [Stage 2] Acquiring intersecting BLM Utah & SITLA public lands (PROGRESS=48)"
if [ "$MODE" = "hang" ]; then
  mkdir -p "$OUT/partial"
  echo "in-flight" > "$OUT/partial/chunk.tmp"
  touch ${JSON.stringify(readyFile)}
  sleep 30
  exit 1
fi
cp -R ${JSON.stringify(bundleRoot)} "$OUT"
echo "==> [Stage 4b] Importing layers into Talus library, building search.sqlite trip pack & collection"
echo "==> Completed $REGION"
`,
    { mode: 0o755 },
  );

  return { scriptPath, modeFile, readyFile };
}

export interface TalusServerInstance {
  baseURL: string;
  origin: string;
  libraryDir: string;
  packDir: string;
  stateDir: string;
  operatorToken: string;
  talusBin: string;
  stop(): Promise<void>;
}

export async function startTalusServer(opts: {
  operatorToken?: string;
  acquireScript?: string;
  routingURL?: string;
  ollamaURL?: string;
} = {}): Promise<TalusServerInstance> {
  const talusBin = ensureTalusBinary();
  const workDir = makeWorkDir("srv-");
  const { libraryDir, packDir } = prepareIsolatedLeadvilleFixtures(workDir, talusBin);
  const stateDir = join(workDir, "state");
  mkdirSync(stateDir, { recursive: true });

  const port = await getFreePort();
  const operatorToken = opts.operatorToken ?? "";
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DISPLAY" && k !== "WAYLAND_DISPLAY") env[k] = v;
  }
  env.TMPDIR = resolveSafeTmpBase();
  if (operatorToken) env.TALUS_OPERATOR_TOKEN = operatorToken;
  else delete env.TALUS_OPERATOR_TOKEN;
  if (opts.acquireScript) env.TALUS_ACQUIRE_SCRIPT = opts.acquireScript;
  if (opts.routingURL) env.TALUS_ROUTING_URL = opts.routingURL;
  else delete env.TALUS_ROUTING_URL;
  if (opts.ollamaURL) env.TALUS_OLLAMA_URL = opts.ollamaURL;
  else delete env.TALUS_OLLAMA_URL;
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
      packDir,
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
    packDir,
    stateDir,
    operatorToken,
    talusBin,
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

export interface HeadlessBrowserCluster {
  debuggerOrigin: string;
  openPage(opts?: { width?: number; height?: number; mobile?: boolean; deviceScaleFactor?: number }): Promise<E2EPage>;
  stop(): Promise<void>;
}

export interface E2EPage {
  requests: string[];
  externalRequests: string[];
  pageErrors: string[];
  consoleErrors: string[];
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  evaluate<T = any>(expression: string): Promise<T>;
  until<T = any>(expression: string, description?: string, timeoutMs?: number): Promise<T>;
  goto(url: string): Promise<void>;
  reload(): Promise<void>;
  setViewport(opts: { width: number; height: number; mobile?: boolean; deviceScaleFactor?: number }): Promise<void>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  attachFile(selector: string, filename: string, content: string, mimeType: string): Promise<void>;
  submit(formSelector: string): Promise<void>;
  waitForMapReady(opts?: { timeoutMs?: number }): Promise<void>;
  assertZeroErrorsAndWANLeaks(allowedOrigin: string): Promise<void>;
  close(): Promise<void>;
}

const BOOTSTRAP_PAGE_HOOK = `(() => {
  window.__e2eCSPViolations = [];
  window.addEventListener("securitypolicyviolation", event => {
    window.__e2eCSPViolations.push(event.violatedDirective + ":" + event.blockedURI);
  });
  import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
    if (Map.prototype.__e2eHooked) return;
    const origAddControl = Map.prototype.addControl;
    Map.prototype.addControl = function (...args) {
      window.testMap = this;
      return origAddControl.apply(this, args);
    };
    Map.prototype.__e2eHooked = true;
  }).catch(() => {});
})();`;

function isLoopbackURL(rawUrl: string): boolean {
  if (!/^(https?|wss?):/i.test(rawUrl)) return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

const COLD_MAP_READY_TIMEOUT_MS = 60000;
const WARM_MAP_READY_TIMEOUT_MS = 25000;
const COLD_MAP_LAYERS_TIMEOUT_MS = 30000;
const WARM_MAP_LAYERS_TIMEOUT_MS = 20000;

async function warmUpSwiftShader(debuggerOrigin: string): Promise<void> {
  let tabId = "";
  let socket: WebSocket | null = null;
  try {
    const newTabRes = await fetch(`${debuggerOrigin}/json/new?about:blank`, { method: "PUT" });
    if (!newTabRes.ok) return;
    const tab = (await newTabRes.json()) as { id: string; webSocketDebuggerUrl: string };
    tabId = tab.id;
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error("SwiftShader warm-up socket timeout")), 10000);
      socket!.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolveOpen();
        },
        { once: true },
      );
      socket!.addEventListener(
        "error",
        err => {
          clearTimeout(timer);
          rejectOpen(err);
        },
        { once: true },
      );
    });
    await new Promise<void>(resolveEval => {
      const timer = setTimeout(resolveEval, 10000);
      socket!.addEventListener("message", ({ data }) => {
        const msg = JSON.parse(String(data));
        if (msg.id === 1) {
          clearTimeout(timer);
          resolveEval();
        }
      });
      socket!.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression: `(() => {
              const canvas = document.createElement("canvas");
              canvas.width = 16;
              canvas.height = 16;
              const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
              if (!gl) return false;
              gl.clearColor(0, 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
              gl.finish();
              return true;
            })()`,
            returnByValue: true,
          },
        }),
      );
    });
  } catch {
    // Best-effort warm-up; waitForMapReady still applies the cold-start budget.
  } finally {
    try {
      socket?.close();
    } catch {
      // Ignore closed socket.
    }
    if (tabId) {
      await fetch(`${debuggerOrigin}/json/close/${tabId}`).catch(() => {});
    }
  }
}

export async function startHeadlessBrowser(): Promise<HeadlessBrowserCluster> {
  const browserBin = findBrowserBinary();
  const workDir = makeWorkDir("chrome-");
  const profileDir = join(workDir, "profile");
  const xdgDir = join(workDir, "xdg");
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(xdgDir, { recursive: true });

  const port = await getFreePort();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DISPLAY" && k !== "WAYLAND_DISPLAY") env[k] = v;
  }
  env.TMPDIR = resolveSafeTmpBase();
  env.XDG_CONFIG_HOME = xdgDir;

  const proc = Bun.spawn(
    [
      browserBin,
      "--headless=new",
      "--ozone-platform=headless",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      "about:blank",
    ],
    {
      cwd: REPO_ROOT,
      env,
      stdout: "ignore",
      stderr: "ignore",
    },
  );

  const debuggerOrigin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 250; i++) {
    try {
      const res = await fetch(`${debuggerOrigin}/json/version`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Waiting for DevTools endpoint.
    }
    await Bun.sleep(80);
  }
  if (!ready) {
    proc.kill();
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(`Headless Chromium failed readiness check on ${debuggerOrigin}`);
  }

  await warmUpSwiftShader(debuggerOrigin);
  let mapWarmedUp = false;

  return {
    debuggerOrigin,
    async openPage(opts = {}) {
      const width = opts.width ?? 1440;
      const height = opts.height ?? 900;
      const mobile = opts.mobile ?? false;
      const deviceScaleFactor = opts.deviceScaleFactor ?? (mobile ? 2 : 1);

      const newTabRes = await fetch(`${debuggerOrigin}/json/new?about:blank`, { method: "PUT" });
      assert.ok(newTabRes.ok, "Chromium must open an isolated CDP tab");
      const tab = (await newTabRes.json()) as { id: string; webSocketDebuggerUrl: string };

      const socket = new WebSocket(tab.webSocketDebuggerUrl);
      await new Promise<void>((resolveOpen, rejectOpen) => {
        socket.addEventListener("open", () => resolveOpen(), { once: true });
        socket.addEventListener("error", err => rejectOpen(err), { once: true });
      });

      let nextID = 0;
      const pending = new Map<
        number,
        { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
      >();
      const requests: string[] = [];
      const externalRequests: string[] = [];
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];

      socket.addEventListener("message", ({ data }) => {
        const msg = JSON.parse(String(data));
        if (msg.method === "Network.requestWillBeSent") {
          const url = String(msg.params?.request?.url ?? "");
          requests.push(url);
          if (!isLoopbackURL(url)) externalRequests.push(url);
        } else if (msg.method === "Runtime.exceptionThrown") {
          const details = msg.params?.exceptionDetails;
          const desc = details?.exception?.description || details?.text || "Uncaught exception";
          pageErrors.push(String(desc));
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          const text = (msg.params?.args ?? [])
            .map((a: any) => a?.value ?? a?.description ?? "")
            .join(" ")
            .trim();
          consoleErrors.push(text || "console.error");
        }
        if (!msg.id) return;
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(`${msg.error.message} (code ${msg.error.code})`));
        else entry.resolve(msg.result);
      });

      function call(method: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<any> {
        const id = ++nextID;
        return new Promise((resolveCall, rejectCall) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            rejectCall(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
          socket.send(JSON.stringify({ id, method, params }));
        });
      }

      async function evaluate<T = any>(expression: string): Promise<T> {
        const res = await call("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.exception?.description ?? `Evaluation failed: ${expression}`);
        }
        return res.result?.value as T;
      }

      async function until<T = any>(
        expression: string,
        description = expression,
        timeoutMs = 20000,
      ): Promise<T> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const val = await evaluate<T>(expression);
          if (val) return val;
          await Bun.sleep(90);
        }
        throw new Error(`Timed out waiting for: ${description}`);
      }

      async function setViewport(vp: {
        width: number;
        height: number;
        mobile?: boolean;
        deviceScaleFactor?: number;
      }): Promise<void> {
        await call("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: vp.deviceScaleFactor ?? (vp.mobile ? 2 : 1),
          mobile: Boolean(vp.mobile),
        });
      }

      await call("Page.enable");
      await call("Runtime.enable");
      await call("Network.enable");
      await call("Network.setCacheDisabled", { cacheDisabled: true });
      await call("Page.addScriptToEvaluateOnNewDocument", { source: BOOTSTRAP_PAGE_HOOK });
      await setViewport({ width, height, mobile, deviceScaleFactor });

      const page: E2EPage = {
        requests,
        externalRequests,
        pageErrors,
        consoleErrors,
        call,
        evaluate,
        until,
        setViewport,
        async goto(url: string) {
          await call("Page.navigate", { url });
        },
        async reload() {
          await evaluate("window.testMap = undefined");
          await call("Page.reload", { ignoreCache: true });
        },
        async waitForMapReady(opts = {}) {
          const coldStart = !mapWarmedUp;
          const canvasTimeoutMs = opts.timeoutMs ?? (coldStart ? COLD_MAP_READY_TIMEOUT_MS : WARM_MAP_READY_TIMEOUT_MS);
          const layersTimeoutMs = opts.timeoutMs ?? (coldStart ? COLD_MAP_LAYERS_TIMEOUT_MS : WARM_MAP_LAYERS_TIMEOUT_MS);
          const collectMapDiagnostics = async (): Promise<string> => {
            try {
              const snapshot = await evaluate<Record<string, unknown>>(`(() => {
                const canvas = document.querySelector("#map canvas.maplibregl-canvas");
                const rect = canvas ? canvas.getBoundingClientRect() : null;
                const credit = document.querySelector("#credit");
                return {
                  readyState: document.readyState,
                  href: location.href,
                  hasCanvas: Boolean(canvas),
                  canvasWidth: rect ? Math.round(rect.width) : 0,
                  canvasHeight: rect ? Math.round(rect.height) : 0,
                  creditHidden: credit ? credit.hidden : null,
                  creditText: credit?.textContent?.trim()?.slice(0, 120) ?? "",
                  hasTestMap: Boolean(window.testMap),
                  hasGpxLayer: Boolean(window.testMap?.getLayer?.("gpx-line")),
                };
              })()`);
              return JSON.stringify({
                coldStart,
                canvasTimeoutMs,
                layersTimeoutMs,
                ...snapshot,
                pageErrors: pageErrors.slice(-5),
                consoleErrors: consoleErrors.slice(-5),
                recentRequests: requests.slice(-10),
              });
            } catch (diagErr) {
              return JSON.stringify({
                coldStart,
                canvasTimeoutMs,
                layersTimeoutMs,
                diagError: diagErr instanceof Error ? diagErr.message : String(diagErr),
                pageErrors: pageErrors.slice(-5),
                consoleErrors: consoleErrors.slice(-5),
                recentRequests: requests.slice(-10),
              });
            }
          };
          try {
            await until(
              `Boolean(
                document.querySelector("#map canvas.maplibregl-canvas") &&
                document.querySelector("#map canvas.maplibregl-canvas").getBoundingClientRect().width > 200 &&
                document.querySelector("#credit")?.hidden === false
              )`,
              `MapLibre WebGL canvas and attribution ready (${canvasTimeoutMs}ms, coldStart=${coldStart})`,
              canvasTimeoutMs,
            );
            const hasHookedMap = await evaluate<boolean>('Boolean(window.testMap?.getLayer("gpx-line"))');
            if (!hasHookedMap) {
              await evaluate(`import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
                if (!Map.prototype.__e2eHooked) {
                  const origAddControl = Map.prototype.addControl;
                  Map.prototype.addControl = function (...args) {
                    window.testMap = this;
                    return origAddControl.apply(this, args);
                  };
                  Map.prototype.__e2eHooked = true;
                }
                document.querySelector("#archives button.archive-select")?.click();
              })`);
            }
            await until(
              'Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit")?.hidden === false',
              `MapLibre field layers mounted (${layersTimeoutMs}ms, coldStart=${coldStart})`,
              layersTimeoutMs,
            );
            mapWarmedUp = true;
          } catch (err) {
            const diagnostics = await collectMapDiagnostics();
            const message = err instanceof Error ? err.message : String(err);
            throw new Error(`${message}\nMap readiness diagnostics: ${diagnostics}`);
          }
        },
        async click(selector: string) {
          await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `visible selector ${selector}`);
          await evaluate(`(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) throw new Error("Missing element: " + ${JSON.stringify(selector)});
            el.click();
          })()`);
        },
        async fill(selector: string, value: string) {
          await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `input selector ${selector}`);
          await evaluate(`(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) throw new Error("Missing input: " + ${JSON.stringify(selector)});
            el.focus();
            const proto = el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : el instanceof HTMLSelectElement
                ? HTMLSelectElement.prototype
                : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, "value");
            if (desc && desc.set) desc.set.call(el, ${JSON.stringify(value)});
            else el.value = ${JSON.stringify(value)};
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
        },
        async attachFile(selector: string, filename: string, content: string, mimeType: string) {
          await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `file input ${selector}`);
          await evaluate(`(() => {
            const input = document.querySelector(${JSON.stringify(selector)});
            if (!input) throw new Error("Missing file input: " + ${JSON.stringify(selector)});
            const dt = new DataTransfer();
            dt.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(filename)}, { type: ${JSON.stringify(mimeType)} }));
            input.files = dt.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
        },
        async submit(formSelector: string) {
          await until(`Boolean(document.querySelector(${JSON.stringify(formSelector)}))`, `form ${formSelector}`);
          await evaluate(`(() => {
            const form = document.querySelector(${JSON.stringify(formSelector)});
            if (!form) throw new Error("Missing form: " + ${JSON.stringify(formSelector)});
            form.requestSubmit();
          })()`);
        },
        async assertZeroErrorsAndWANLeaks(allowedOrigin: string) {
          const cspViolations = (await evaluate<string[]>("window.__e2eCSPViolations ?? []")) ?? [];
          assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got ${JSON.stringify(cspViolations)}`);
          assert.deepEqual(
            externalRequests,
            [],
            `Expected zero external non-loopback requests, got ${JSON.stringify(externalRequests)}`,
          );
          const foreignLoopback = requests.filter(
            u => /^https?:/i.test(u) && new URL(u).origin !== allowedOrigin,
          );
          assert.deepEqual(
            foreignLoopback,
            [],
            `Expected all HTTP requests to target ${allowedOrigin}, got ${JSON.stringify(foreignLoopback)}`,
          );
          assert.deepEqual(pageErrors, [], `Expected zero uncaught page errors, got ${JSON.stringify(pageErrors)}`);
          assert.deepEqual(consoleErrors, [], `Expected zero console.error logs, got ${JSON.stringify(consoleErrors)}`);
        },
        async close() {
          try {
            socket.close();
          } catch {
            // Ignore closed socket.
          }
          await fetch(`${debuggerOrigin}/json/close/${tab.id}`).catch(() => {});
        },
      };
      return page;
    },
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

export function readFileBytes(filePath: string): Uint8Array {
  return new Uint8Array(readFileSync(filePath));
}
