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
});
