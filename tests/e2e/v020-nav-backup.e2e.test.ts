import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupCachedBinary,
  ensureTalusBinary,
  makeWorkDir,
  rmWorkDir,
  runCommandChecked,
  startHeadlessBrowser,
  startTalusServer,
  type E2EPage,
  type HeadlessBrowserCluster,
} from "./harness";

let browser: HeadlessBrowserCluster;

beforeAll(async () => {
  ensureTalusBinary();
  browser = await startHeadlessBrowser();
}, 60000);

afterAll(async () => {
  if (browser) await browser.stop();
  cleanupCachedBinary();
}, 30000);

const EARTH_RADIUS_KM = 6371.0088;
type LngLat = [number, number];

const toRad = (deg: number): number => (deg * Math.PI) / 180;
const toDeg = (rad: number): number => (rad * 180) / Math.PI;

function haversineKm(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// True initial bearing from a to b in degrees clockwise from north, [0, 360).
function initialBearingDeg(a: LngLat, b: LngLat): number {
  const dLon = toRad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(toRad(b[1]));
  const x =
    Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function circularDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

interface ParsedGpx {
  parseError: string;
  version: string;
  waypoints: Array<{ lat: number; lon: number; name: string }>;
  tracks: Array<{ name: string; points: number }>;
}

// Parse GPX in the headless browser so well-formedness is checked by a real XML parser (Bun ships none).
async function parseGpxInBrowser(page: E2EPage, xml: string): Promise<ParsedGpx> {
  return page.evaluate<ParsedGpx>(`(() => {
    const doc = new DOMParser().parseFromString(${JSON.stringify(xml)}, "application/xml");
    const err = doc.querySelector("parsererror");
    const root = doc.documentElement;
    const text = (el, tag) => el.getElementsByTagName(tag)[0]?.textContent ?? "";
    return {
      parseError: err ? err.textContent ?? "parsererror" : "",
      version: root?.getAttribute("version") ?? "",
      waypoints: Array.from(doc.getElementsByTagName("wpt")).map(w => ({
        lat: Number(w.getAttribute("lat")),
        lon: Number(w.getAttribute("lon")),
        name: text(w, "name"),
      })),
      tracks: Array.from(doc.getElementsByTagName("trk")).map(t => ({
        name: text(t, "name"),
        points: t.getElementsByTagName("trkpt").length,
      })),
    };
  })()`);
}

async function postJSON(origin: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function findFile(root: string, basename: string): string | null {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = findFile(full, basename);
      if (nested) return nested;
    } else if (entry.name === basename) {
      return full;
    }
  }
  return null;
}

const TRACK_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="talus-e2e" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Weston Pass Loop</name><trkseg>
    <trkpt lat="39.1100" lon="-106.1700"><ele>3500</ele></trkpt>
    <trkpt lat="39.1150" lon="-106.1750"><ele>3540</ele></trkpt>
    <trkpt lat="39.1200" lon="-106.1800"><ele>3580</ele></trkpt>
  </trkseg></trk>
</gpx>`;

describe("v0.2.0 GPX export, rig-state backup, and offline measure tool E2E", () => {
  test(
    "GET /api/user/export.gpx returns a valid GPX 1.1 attachment with saved waypoints and tracks",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage({ width: 1440, height: 900 });
      try {
        // 1. An empty store still exports a well-formed, empty GPX 1.1 document.
        const emptyRes = await fetch(`${server.origin}/api/user/export.gpx`);
        assert.equal(emptyRes.status, 200, "GET /api/user/export.gpx must return 200 on an empty store");
        assert.match(emptyRes.headers.get("content-type") ?? "", /gpx\+xml/i);
        assert.match(emptyRes.headers.get("content-disposition") ?? "", /^attachment;\s*filename="?[^"]+\.gpx"?/i);
        const emptyParsed = await parseGpxInBrowser(page, await emptyRes.text());
        assert.equal(emptyParsed.parseError, "", `Empty export must be well-formed XML: ${emptyParsed.parseError}`);
        assert.equal(emptyParsed.version, "1.1");
        assert.equal(emptyParsed.waypoints.length, 0);
        assert.equal(emptyParsed.tracks.length, 0);

        // 2. Save two waypoints (one with XML-special characters) and one 3-point track.
        const specialName = `Camp & <Creek> "Ridge"`;
        const wp1 = await postJSON(server.origin, "/api/user/waypoints", {
          name: specialName,
          lat: 39.2504,
          lon: -106.2931,
          notes: "Dispersed site",
        });
        assert.equal(wp1.status, 201);
        const wp2 = await postJSON(server.origin, "/api/user/waypoints", {
          name: "Fuel Leadville",
          lat: 39.2508,
          lon: -106.2925,
          notes: "",
        });
        assert.equal(wp2.status, 201);
        const trk = await postJSON(server.origin, "/api/user/tracks", { name: "Weston Pass Loop", gpx: TRACK_GPX });
        assert.equal(trk.status, 201, `Track create failed: ${await trk.clone().text()}`);

        // 3. Export contains every saved item with exact coordinates and correctly escaped names.
        const res = await fetch(`${server.origin}/api/user/export.gpx`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type") ?? "", /gpx\+xml/i);
        assert.match(res.headers.get("content-disposition") ?? "", /^attachment/i);
        const xml = await res.text();
        assert.ok(!/https?:\/\/(?!www\.topografix\.com|www\.w3\.org)/i.test(xml), "Export must not embed external URLs");
        const parsed = await parseGpxInBrowser(page, xml);
        assert.equal(parsed.parseError, "", `Export must be well-formed XML: ${parsed.parseError}`);
        assert.equal(parsed.version, "1.1");
        assert.equal(parsed.waypoints.length, 2);
        const special = parsed.waypoints.find(w => w.name === specialName);
        assert.ok(special, `Expected escaped waypoint name round-trip, got ${JSON.stringify(parsed.waypoints)}`);
        assert.ok(Math.abs(special.lat - 39.2504) < 1e-6 && Math.abs(special.lon - -106.2931) < 1e-6);
        assert.ok(parsed.waypoints.some(w => w.name === "Fuel Leadville"));
        assert.equal(parsed.tracks.length, 1);
        assert.equal(parsed.tracks[0]?.name, "Weston Pass Loop");
        assert.equal(parsed.tracks[0]?.points, 3);

        // 4. Export is read-only and public like the other /api/user routes: it must not require or leak operator state.
        const post = await fetch(`${server.origin}/api/user/export.gpx`, { method: "POST" });
        assert.ok([404, 405].includes(post.status), `POST /api/user/export.gpx must be rejected, got ${post.status}`);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    90000,
  );

  test(
    "POST /api/operator/backup is token-gated and writes a verified tar.gz of user.sqlite and jobs.json",
    async () => {
      // 1. Unconfigured operator token: backups are disabled with 503, like every other operator mutation.
      const locked = await startTalusServer();
      try {
        const res = await fetch(`${locked.origin}/api/operator/backup`, { method: "POST" });
        assert.equal(res.status, 503, "POST /api/operator/backup must return 503 when TALUS_OPERATOR_TOKEN is unset");
        assert.equal(existsSync(join(locked.stateDir, "backups")), false, "No backup directory may be created while locked");
      } finally {
        await locked.stop();
      }

      const operatorToken = "e2e-v020-backup-operator-token";
      const server = await startTalusServer({ operatorToken });
      const scratch = makeWorkDir("v020-backup-");
      try {
        // 2. Seed field data so the snapshot has something to prove.
        const waypointName = "Backup Proof Trailhead";
        const wp = await postJSON(server.origin, "/api/user/waypoints", {
          name: waypointName,
          lat: 39.2406,
          lon: -106.2801,
          notes: "must survive the backup",
        });
        assert.equal(wp.status, 201);

        // 3. Auth matrix: no token -> 401, wrong token -> 403, nothing written.
        const noAuth = await fetch(`${server.origin}/api/operator/backup`, { method: "POST" });
        assert.equal(noAuth.status, 401, "POST /api/operator/backup without a bearer token must return 401");
        const wrongAuth = await fetch(`${server.origin}/api/operator/backup`, {
          method: "POST",
          headers: { Authorization: "Bearer not-the-token" },
        });
        assert.equal(wrongAuth.status, 403, "POST /api/operator/backup with a wrong bearer token must return 403");
        const backupsDir = join(server.stateDir, "backups");
        assert.equal(
          existsSync(backupsDir) ? readdirSync(backupsDir).length : 0,
          0,
          "Rejected requests must not write a backup",
        );

        // 4. Authorized backup returns {path, sizeBytes, sha256}; path is relative to the state dir.
        const ok = await fetch(`${server.origin}/api/operator/backup`, {
          method: "POST",
          headers: { Authorization: `Bearer ${operatorToken}` },
        });
        assert.equal(ok.status, 200, `Authorized backup must return 200, got ${ok.status}: ${await ok.clone().text()}`);
        const body = (await ok.json()) as { path?: string; sizeBytes?: number; sha256?: string };
        assert.ok(typeof body.path === "string" && body.path.length > 0, `Expected path in ${JSON.stringify(body)}`);
        assert.equal(isAbsolute(body.path), false, "Backup path must be relative so no host paths leak");
        assert.ok(!body.path.split("/").includes(".."), "Backup path must not traverse upward");
        assert.match(body.path, /^backups\/talus-backup-\d{8}T\d{6}Z\.tar\.gz$/);
        assert.match(String(body.sha256), /^[0-9a-f]{64}$/);

        const archivePath = join(server.stateDir, body.path);
        assert.equal(existsSync(archivePath), true, "Backup archive must exist under the state directory");
        const onDiskSize = statSync(archivePath).size;
        assert.ok(onDiskSize > 0);
        assert.equal(body.sizeBytes, onDiskSize, "sizeBytes must equal the archive size on disk");
        assert.equal(sha256File(archivePath), body.sha256, "sha256 must match the archive bytes");

        // 5. The archive is a real gzip tar containing a valid user.sqlite (with the seeded waypoint) and jobs.json.
        const listing = runCommandChecked(["tar", "-tzf", archivePath]).stdout.split("\n").filter(Boolean);
        assert.ok(
          listing.every(entry => !isAbsolute(entry) && !entry.split("/").includes("..")),
          `Archive entries must be relative and non-traversing: ${JSON.stringify(listing)}`,
        );
        const extractDir = join(scratch, "extracted");
        mkdirSync(extractDir, { recursive: true });
        runCommandChecked(["tar", "-xzf", archivePath, "-C", extractDir]);

        const sqlitePath = findFile(extractDir, "user.sqlite");
        assert.ok(sqlitePath, `Archive must contain user.sqlite, got ${JSON.stringify(listing)}`);
        const db = new Database(sqlitePath, { readonly: true });
        try {
          const integrity = db.query("PRAGMA integrity_check").get() as { integrity_check?: string } | null;
          assert.equal(integrity?.integrity_check, "ok", "Backed-up user.sqlite must pass PRAGMA integrity_check");
          const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(
            row => row.name,
          );
          const dump = tables.map(name => JSON.stringify(db.query(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all())).join("\n");
          assert.ok(dump.includes(waypointName), "Backed-up user.sqlite must contain the seeded waypoint");
        } finally {
          db.close();
        }

        const jobsPath = findFile(extractDir, "jobs.json");
        assert.ok(jobsPath, `Archive must contain jobs.json, got ${JSON.stringify(listing)}`);
        JSON.parse(readFileSync(jobsPath, "utf8"));

        // 6. The live rig keeps serving after the online snapshot, and the backup is recorded in the jobs ledger.
        const stillServing = await fetch(`${server.origin}/api/user/waypoints`);
        assert.equal(stillServing.status, 200);
        const ledger = readFileSync(join(server.stateDir, "jobs.json"), "utf8");
        assert.match(ledger, /backup/i, "The backup must be recorded in <state>/jobs.json");
      } finally {
        rmWorkDir(scratch);
        await server.stop();
      }
    },
    90000,
  );

  test(
    "#measure-toggle measures multi-leg distance and true bearing offline in WAN-blocked Chromium",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage({ width: 1440, height: 900 });

      const clickLngLat = async ([lng, lat]: LngLat): Promise<void> => {
        const pt = await page.evaluate<{ x: number; y: number }>(`(() => {
          const rect = document.querySelector("#map canvas.maplibregl-canvas").getBoundingClientRect();
          const p = window.testMap.project([${lng}, ${lat}]);
          return { x: rect.left + p.x, y: rect.top + p.y };
        })()`);
        await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
        await page.call("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await page.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      };

      const readout = (): Promise<{
        legs: number;
        km: number;
        bearing: number;
        units: string;
        text: string;
      } | null> =>
        page.evaluate(`(() => {
          const el = document.querySelector("#measure-readout");
          if (!el) return null;
          return {
            legs: Number(el.dataset.legCount),
            km: Number(el.dataset.distanceKm),
            bearing: Number(el.dataset.bearingDeg),
            units: el.dataset.units ?? "",
            text: el.textContent ?? "",
          };
        })()`);

      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('[data-view="map"]');

        // Park the camera on three well-separated Leadville points (z11 keeps every click clear of the floating chrome).
        const a: LngLat = [-106.35, 39.25];
        const b: LngLat = [-106.25, 39.25];
        const c: LngLat = [-106.25, 39.3];
        await page.evaluate(`void window.testMap.jumpTo({ center: [-106.30, 39.25], zoom: 11 })`);
        await page.evaluate(`new Promise(resolve => window.testMap.once("idle", () => resolve(true)))`);

        // 1. Toggle exists, starts unpressed, and shows no readout.
        assert.equal(await page.evaluate<string>('document.querySelector("#measure-toggle")?.getAttribute("aria-pressed") ?? "missing"'), "false");
        assert.equal(await readout(), null, "No measure readout before any vertices exist");

        await page.click("#measure-toggle");
        await page.until('document.querySelector("#measure-toggle")?.getAttribute("aria-pressed") === "true"', "measure mode on");

        // 2. First vertex only: still no readout (needs >= 2 vertices).
        await clickLngLat(a);
        await Bun.sleep(150);
        assert.equal(await readout(), null, "A single vertex must not render a readout");

        // 3. Second vertex: one leg, ~90 degrees, haversine distance.
        await clickLngLat(b);
        await page.until('Boolean(document.querySelector("#measure-readout"))', "measure readout after 2 vertices");
        const leg1 = await readout();
        assert.ok(leg1);
        const d1 = haversineKm(a, b);
        assert.equal(leg1.legs, 1);
        assert.ok(Math.abs(leg1.km - d1) / d1 < 0.005, `Leg 1 distance ${leg1.km} km must be within 0.5% of ${d1.toFixed(3)} km`);
        assert.ok(
          circularDiffDeg(leg1.bearing, initialBearingDeg(a, b)) <= 1,
          `Leg 1 bearing ${leg1.bearing}° must be within 1° of ${initialBearingDeg(a, b).toFixed(2)}°`,
        );
        assert.match(leg1.text, /\d+(\.\d+)?\s?(mi|km)\b/, `Readout text must show a distance with units: ${leg1.text}`);
        assert.match(leg1.text, /\d{1,3}(\.\d)?\s?°/, `Readout text must show a bearing in degrees: ${leg1.text}`);
        assert.equal(leg1.units, await page.evaluate<string>("document.documentElement.dataset.units"));

        // 4. Third vertex: two legs, cumulative distance, bearing of the last leg (~north).
        await clickLngLat(c);
        await page.until('document.querySelector("#measure-readout")?.dataset.legCount === "2"', "second leg measured");
        const leg2 = await readout();
        assert.ok(leg2);
        const total = d1 + haversineKm(b, c);
        assert.ok(Math.abs(leg2.km - total) / total < 0.005, `Total ${leg2.km} km must be within 0.5% of ${total.toFixed(3)} km`);
        assert.ok(
          circularDiffDeg(leg2.bearing, initialBearingDeg(b, c)) <= 1,
          `Last-leg bearing ${leg2.bearing}° must be within 1° of ${initialBearingDeg(b, c).toFixed(2)}°`,
        );

        // 5. Measuring never opens the Feature Inspector, even over BLM/MVUM overlays.
        assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector("#feature-card"))'), false);

        // 6. Clear removes the measurement but keeps measure mode armed; unpressing also clears.
        await page.click("#measure-clear");
        await page.until('!document.querySelector("#measure-readout")', "readout cleared");
        assert.equal(await page.evaluate<string>('document.querySelector("#measure-toggle").getAttribute("aria-pressed")'), "true");

        await clickLngLat(a);
        await clickLngLat(b);
        await page.until('document.querySelector("#measure-readout")?.dataset.legCount === "1"', "fresh leg after clear");
        await page.click("#measure-toggle");
        await page.until('document.querySelector("#measure-toggle")?.getAttribute("aria-pressed") === "false"', "measure mode off");
        await page.until('!document.querySelector("#measure-readout")', "readout removed when measure mode is turned off");

        // 7. Fully offline: zero WAN, CSP, console, or page errors.
        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );
});
