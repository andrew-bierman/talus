import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupHarness,
  createDeterministicAcquireStub,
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
  await cleanupHarness();
}, 30000);

const beforeLoad = (page: E2EPage, source: string) => page.call("Page.addScriptToEvaluateOnNewDocument", { source });

// Stands in for the GPS receiver. emitTestGPS() reports a fix to whatever is watching.
const FAKE_GPS = `(() => {
  let watching = null;
  const fix = ([longitude, latitude], timestamp = Date.now()) => ({ coords: { longitude, latitude, altitude: null, accuracy: 5 }, timestamp });
  navigator.geolocation.watchPosition = success => { watching = success; return 1; };
  navigator.geolocation.clearWatch = () => { watching = null; };
  navigator.geolocation.getCurrentPosition = success => success(fix(window.testPosition));
  window.emitTestGPS = (lon, lat) => watching(fix([lon, lat]));
})()`;

const LEADVILLE_GPX = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="talus-e2e"><trk><name>Loop</name><trkseg>
<trkpt lat="39.2508" lon="-106.2925"/><trkpt lat="39.2120" lon="-106.3550"/></trkseg></trk></gpx>`;

const text = (selector: string) => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;

async function listOf<T>(origin: string, name: "tracks" | "waypoints"): Promise<T[]> {
  const body = (await (await fetch(`${origin}/api/user/${name}`)).json()) as Record<string, T[] | null>;
  return body[name] ?? [];
}

describe("Web client: storage, GPS, saves and live updates", () => {
  test(
    "the map opens in a browser that blocks site data",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await beforeLoad(page, `Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Access is denied for this document.", "SecurityError"); } })`);
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('#units-toggle [data-value="metric"]');
        await page.until('document.documentElement.dataset.units === "metric"', "units still change for this visit");
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "an opened GPX file can be saved once, whatever other tracks are called",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('[data-view="trips"]');
        await page.attachFile("#gpx-file", "loop.gpx", LEADVILLE_GPX, "application/gpx+xml");
        await page.until('Boolean(document.querySelector("#track-save-btn"))', "save offered");
        await page.click("#track-save-btn");
        await page.until(`/^Saved/.test(${text("#track-store-status")})`, "saved");
        assert.equal(await page.evaluate('Boolean(document.querySelector("#track-save-btn"))'), false, "a saved file is not offered again");

        await page.attachFile("#gpx-file", "loop", LEADVILLE_GPX.replace("39.2120", "39.3000"), "application/gpx+xml");
        await page.until('document.querySelector("#gpx-status")?.textContent === "loop"', "other file opened");
        assert.equal(await page.evaluate('Boolean(document.querySelector("#track-save-btn"))'), true, "another file with a used name can be saved");
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "a recording starts where the rig is, survives a reload, and is saved once",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await beforeLoad(page, FAKE_GPS);
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        // Located at breakfast in Leadville, recording from a trailhead 60 km away.
        await page.evaluate("window.testPosition = [-106.2925, 39.2508]");
        await page.click("#locate");
        await page.until(`/accuracy/.test(${text("#location-status")})`, "located");
        await page.click("#record-track-btn");
        await page.evaluate("window.emitTestGPS(-106.9000, 39.6000)");
        await page.evaluate("window.emitTestGPS(-106.9010, 39.6010)");
        await page.until(`/Recording/.test(${text("#record-track-status")})`, "recording");
        assert.match(await page.evaluate<string>(text("#record-track-status")), /Recording · 2 pts · 0\.\d+ mi/);

        await page.reload({ soft: true });
        await page.until(`/Recorded · 2 pts/.test(${text("#record-track-status")})`, "recording kept through a reload", 8000);
        await page.fill("#record-track-name", "Trailhead");
        for (let tap = 0; tap < 2; tap++) {
          await page.click("#record-save-btn");
          await page.until(`/^Saved/.test(${text("#record-track-status")})`, "saved");
        }
        assert.equal((await listOf(server.origin, "tracks")).length, 1, "a second tap must not save the recording again");

        await page.click("#record-clear-btn");
        await page.reload({ soft: true });
        await page.until('Boolean(document.querySelector("#record-track-btn"))', "reloaded");
        assert.equal(await page.evaluate('Boolean(document.querySelector("#record-save-btn"))'), false, "a discarded recording stays gone");
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "a GPX track across the antimeridian is drawn the short way",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('[data-view="trips"]');
        const fiji = LEADVILLE_GPX.replace('lat="39.2508" lon="-106.2925"', 'lat="-16.8" lon="179.9"').replace('lat="39.2120" lon="-106.3550"', 'lat="-16.9" lon="-179.9"');
        await page.attachFile("#gpx-file", "taveuni.gpx", fiji, "application/gpx+xml");
        await page.until(`${text("#gpx-status")} === "taveuni.gpx"`, "opened");
        const lons = await page.evaluate<number[]>(
          'window.testMap.getSource("field-gpx").getData().then(d => d.features[0].geometry.coordinates.map(c => c[0]))',
        );
        assert.ok(Math.abs(lons[0]! - lons[1]!) < 1, `line spans ${lons}`);
        await page.until("window.testMap.getZoom() > 7", "map frames the track, not the world", 5000);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );
});
