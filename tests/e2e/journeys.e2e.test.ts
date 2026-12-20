import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupCachedBinary,
  createDeterministicAcquireStub,
  ensureTalusBinary,
  getFreePort,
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

async function setThemeUI(page: E2EPage, target: "day" | "night"): Promise<void> {
  await page.evaluate(`(() => {
    const radio = document.querySelector('#theme-toggle [data-value="${target}"]');
    if (radio) {
      radio.click();
      return;
    }
    const current = document.documentElement.dataset.theme || "day";
    if (current !== "${target}") {
      document.querySelector("#theme-cycle-btn")?.click();
    }
  })()`);
}

async function setUnitsUI(page: E2EPage, target: "imperial" | "metric"): Promise<void> {
  const hasDirect = await page.evaluate<boolean>(
    `Boolean(document.querySelector('#units-toggle [data-value="${target}"]'))`,
  );
  if (hasDirect) {
    await page.click(`#units-toggle [data-value="${target}"]`);
    return;
  }
  await page.click("#layers-toggle");
  await page.click(`#units-toggle [data-value="${target}"]`);
}

describe("Talus end-to-end user journeys", () => {
  test(
    "Journey 1: offline map, place search, in-view layers, and theme + units persistence across reload",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage({ width: 1440, height: 900 });
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        const canvasBox = await page.evaluate<{ width: number; height: number }>(`(() => {
          const rect = document.querySelector("#map canvas.maplibregl-canvas").getBoundingClientRect();
          return { width: Math.round(rect.width), height: Math.round(rect.height) };
        })()`);
        assert.ok(canvasBox.width >= 1200 && canvasBox.height >= 750, `Unexpected map canvas size: ${JSON.stringify(canvasBox)}`);

        // Offline search returns real Leadville places + OSM attribution and pins selected match.
        await page.fill("#search-input", "Leadville");
        await page.submit("#search-form");
        await page.until(
          'document.querySelectorAll("#search-results .search-hit").length > 0',
          "offline search hits for Leadville",
        );
        const searchSnapshot = await page.evaluate<{ firstHit: string; credit: string }>(`({
          firstHit: document.querySelector("#search-results .search-hit")?.textContent ?? "",
          credit: document.querySelector("#search-credit")?.textContent ?? "",
        })`);
        assert.match(searchSnapshot.firstHit, /Leadville/i);
        assert.match(searchSnapshot.credit, /OpenStreetMap/i);

        await page.click("#search-results .search-hit");
        await page.until(
          'window.testMap.getSource("field-search")?.serialize?.() !== undefined || Boolean(window.testMap.getSource("field-search"))',
          "field-search source populated",
        );
        const searchPinCount = await page.evaluate<number>(
          'window.testMap.getSource("field-search").getData().then(d => d.features.length)',
        );
        assert.equal(searchPinCount, 1);

        // Open Map Layers and toggle imagery switch cleanly.
        await page.click("#layers-toggle");
        await page.until('document.querySelector("#layers-panel")?.hidden === false', "layers panel open");
        const scopeText = await page.evaluate<string>(
          'document.querySelector("#layers-scope-filter")?.textContent ?? ""',
        );
        assert.match(scopeText, /In view \(\d+\)/);

        const beforeImagery = await page.evaluate<boolean>(
          'document.querySelector(\'[role="switch"][data-raster-role="imagery"]\')?.getAttribute("aria-checked") === "true"',
        );
        assert.equal(beforeImagery, false);
        await page.click('[role="switch"][data-raster-role="imagery"]');
        await page.until(
          'document.querySelector(\'[role="switch"][data-raster-role="imagery"]\')?.getAttribute("aria-checked") === "true"',
          "imagery switch flipped on",
        );
        const rasterCount = await page.evaluate<number>(
          'window.testMap.getStyle().layers.filter(l => l.type === "raster" && l.id.startsWith("raster-")).length',
        );
        assert.ok(rasterCount >= 2);

        // Switch Daylight -> Night Cabin and imperial (mi) -> metric (km), then reload full page.
        await setThemeUI(page, "night");
        await setUnitsUI(page, "metric");
        await page.until(
          'document.documentElement.dataset.theme === "night" && document.documentElement.dataset.units === "metric"',
          "night theme and metric units active",
        );
        await page.until(
          '/km|\\bm\\b/.test(document.querySelector(".maplibregl-ctrl-scale")?.textContent ?? "")',
          "metric MapLibre scale bar",
        );

        await page.reload();
        await page.waitForMapReady();

        const persisted = await page.evaluate<{
          themeAttr: string;
          unitsAttr: string;
          storedTheme: string | null;
          storedUnits: string | null;
          groundColor: string;
          scaleText: string;
        }>(`({
          themeAttr: document.documentElement.dataset.theme ?? "",
          unitsAttr: document.documentElement.dataset.units ?? "",
          storedTheme: localStorage.getItem("talus-theme"),
          storedUnits: localStorage.getItem("talus-units"),
          groundColor: window.testMap.getPaintProperty("ground", "background-color"),
          scaleText: document.querySelector(".maplibregl-ctrl-scale")?.textContent ?? "",
        })`);
        assert.equal(persisted.themeAttr, "night");
        assert.equal(persisted.unitsAttr, "metric");
        assert.equal(persisted.storedTheme, "night");
        assert.equal(persisted.storedUnits, "metric");
        assert.equal(persisted.groundColor, "#08090c");
        assert.match(persisted.scaleText, /km|\bm\b/);

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "Journey 2: waypoint + GPX WAL persistence, corridor pack slicing, offline QR modal, and resumable CLI fetch",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage({ width: 1440, height: 900 });
      const fetchScratch = makeWorkDir("cli-fetch-");
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        // Open Trips & Packs, save a waypoint, and upload + persist a GPX track to user.sqlite.
        await page.click('[data-view="trips"]');
        await page.until('Boolean(document.querySelector("#waypoint-new-toggle"))', "Trips panel mounted");

        const formHidden = await page.evaluate<boolean>('document.querySelector("#waypoint-form")?.hidden ?? true');
        if (formHidden) await page.click("#waypoint-new-toggle");

        await page.fill("#waypoint-name", "Mosquito Pass Saddle");
        await page.fill("#waypoint-coords", "-106.1850, 39.2815");
        await page.fill("#waypoint-notes", "13,185 ft high-clearance saddle");
        await page.submit("#waypoint-form");
        await page.until(
          'Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(el => el.textContent.includes("Mosquito Pass Saddle"))',
          "waypoint saved in list",
        );

        const corridorGPX = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="talus-e2e">
          <trk><name>Halfmoon Basin Trail</name><trkseg>
            <trkpt lat="39.2508" lon="-106.2925"><ele>3094</ele></trkpt>
            <trkpt lat="39.2120" lon="-106.3550"><ele>3190</ele></trkpt>
            <trkpt lat="39.1605" lon="-106.4250"><ele>3060</ele></trkpt>
          </trkseg></trk>
        </gpx>`;
        await page.attachFile("#gpx-file", "halfmoon-corridor.gpx", corridorGPX, "application/gpx+xml");
        await page.until(
          '(document.querySelector("#gpx-status")?.textContent ?? "").includes("halfmoon-corridor.gpx")',
          "GPX track parsed",
        );
        await page.fill("#track-save-name", "Halfmoon Basin Trail");
        await page.click("#track-save-btn");
        await page.until(
          'Array.from(document.querySelectorAll("#saved-track-list .track-load-btn")).some(el => el.textContent.includes("Halfmoon Basin Trail"))',
          "GPX track saved to user.sqlite",
        );

        // Reload full page and assert both Waypoint and GPX track persist from WAL user.sqlite.
        await page.reload();
        await page.waitForMapReady();
        await page.click('[data-view="trips"]');
        await page.until(
          'Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(el => el.textContent.includes("Mosquito Pass Saddle"))',
          "persisted waypoint after reload",
        );
        await page.until(
          'Array.from(document.querySelectorAll("#saved-track-list .track-load-btn")).some(el => el.textContent.includes("Halfmoon Basin Trail"))',
          "persisted GPX track after reload",
        );

        // Load persisted GPX track and slice a buffered GPX corridor pack via the live UI.
        await page.click("#saved-track-list .track-load-btn");
        await page.until(
          'window.testMap.getSource("field-gpx").getData().then(d => d.features.length >= 1)',
          "loaded persisted GPX geometry onto map",
        );
        await page.click('#slice-mode [data-value="corridor"]');
        await page.fill("#slice-name", "Halfmoon Resumable Corridor");
        await page.submit("#pack-slice-form");
        await page.until(
          'Array.from(document.querySelectorAll("#sliced-pack-list .pack-item strong")).some(el => el.textContent === "Halfmoon Resumable Corridor")',
          "sliced pack rendered in Saved Packs",
        );

        // Open offline SVG QR modal for the newly sliced pack and verify crisp <svg><path> rendering.
        await page.evaluate(`(() => {
          const row = Array.from(document.querySelectorAll("#sliced-pack-list .pack-item"))
            .find(li => li.querySelector("strong")?.textContent === "Halfmoon Resumable Corridor");
          if (!row) throw new Error("Missing sliced pack row");
          row.querySelector(".pack-qr-btn").click();
        })()`);
        await page.until('Boolean(document.querySelector("#qr-svg path"))', "offline SVG QR modal rendered");

        const qrDetails = await page.evaluate<{ tag: string; qrValue: string; pathLen: number }>(`({
          tag: document.querySelector("#qr-svg")?.tagName.toLowerCase() ?? "",
          qrValue: document.querySelector("#qr-svg")?.dataset?.qrValue ?? "",
          pathLen: document.querySelector("#qr-svg path")?.getAttribute("d")?.length ?? 0,
        })`);
        assert.equal(qrDetails.tag, "svg");
        assert.match(qrDetails.qrValue, /^http:\/\/127\.0\.0\.1:\d+\/packs\/[^/]+\/manifest\.json$/);
        assert.ok(qrDetails.pathLen > 120, `Expected non-trivial QR SVG path, got ${qrDetails.pathLen}`);

        await page.click('#qr-modal [aria-label="Close QR code"]');
        await page.until('!document.querySelector("#qr-modal")', "QR modal closed");

        // Simulate an interrupted partial download (.partial/map.pmtiles) via HTTP 206 Range, then resume via `./talus pack fetch` and verify with `./talus pack verify`.
        const manifestURL = qrDetails.qrValue;
        const manifestRes = await fetch(manifestURL);
        assert.equal(manifestRes.status, 200);
        const manifest = (await manifestRes.json()) as {
          files: Array<{ name: string; bytes: number; sha256: string }>;
        };
        const mapFile = manifest.files.find(f => f.name === "map.pmtiles");
        assert.ok(mapFile && mapFile.bytes > 128, `Expected map.pmtiles in sliced pack manifest`);

        const splitBytes = Math.floor(mapFile.bytes / 2);
        const mapAssetURL = new URL("map.pmtiles", manifestURL).href;
        const rangeRes = await fetch(mapAssetURL, {
          headers: { Range: `bytes=0-${splitBytes - 1}` },
        });
        assert.equal(rangeRes.status, 206, "Sliced pack endpoint must serve HTTP 206 Partial Content");
        const partialChunk = new Uint8Array(await rangeRes.arrayBuffer());
        assert.equal(partialChunk.byteLength, splitBytes);

        const destPackDir = join(fetchScratch, "resumed-corridor-pack");
        const partialDir = `${destPackDir}.partial`;
        mkdirSync(partialDir, { recursive: true });
        writeFileSync(join(partialDir, "map.pmtiles"), partialChunk);

        runCommandChecked([server.talusBin, "pack", "fetch", "-out", destPackDir, manifestURL]);
        assert.equal(existsSync(partialDir), false, ".partial staging directory must promote cleanly on completion");
        assert.equal(statSync(join(destPackDir, "map.pmtiles")).size, mapFile.bytes);

        // `./talus pack verify` exits 0 on valid SHA-256 digests and non-zero if a single byte is corrupted.
        runCommandChecked([server.talusBin, "pack", "verify", destPackDir]);

        const tamperedDir = join(fetchScratch, "tampered-corridor-pack");
        cpSync(destPackDir, tamperedDir, { recursive: true });
        const tamperedMap = readFileSync(join(tamperedDir, "map.pmtiles"));
        tamperedMap[tamperedMap.length - 1] ^= 0xff;
        writeFileSync(join(tamperedDir, "map.pmtiles"), tamperedMap);
        const tamperRes = Bun.spawnSync([server.talusBin, "pack", "verify", tamperedDir], {
          stdout: "pipe",
          stderr: "pipe",
        });
        assert.notEqual(tamperRes.exitCode, 0, "talus pack verify must reject corrupted pack bytes");

        const findOut = runCommandChecked([server.talusBin, "pack", "find", destPackDir, "Leadville"]);
        const foundPlaces = JSON.parse(findOut.stdout) as Array<{ name: string }>;
        assert.ok(Array.isArray(foundPlaces) && foundPlaces.some(p => /Leadville/i.test(p.name)));

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        rmWorkDir(fetchScratch);
        await page.close();
        await server.stop();
      }
    },
    60000,
  );

  test(
    "Journey 3: expired vs active advisories, nav alert count, and offline manual byte-for-byte round-trip",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage({ width: 1440, height: 900 });
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        await page.click('[data-view="reference"]');
        await page.until('Boolean(document.querySelector("#advisory-new-toggle"))', "Reference view mounted");

        // 1. Create an EXPIRED advisory via the UI.
        await page.click("#advisory-new-toggle");
        await page.fill("#advisory-title-input", "CR-3 Early Snowdrift Closure");
        await page.fill("#advisory-source-input", "Lake County Road & Bridge");
        await page.fill("#advisory-expires-input", "2021-04-15");
        await page.fill("#advisory-body-input", "Impassable snowdrift above 11,400 ft near St. Kevin Gulch.");
        await page.submit("#advisory-form");
        await page.until(
          'Array.from(document.querySelectorAll("#advisory-list .advisory-item")).some(el => el.textContent.includes("CR-3 Early Snowdrift Closure"))',
          "expired advisory rendered",
        );

        // 2. Create an ACTIVE advisory via the UI.
        await page.click("#advisory-new-toggle");
        await page.fill("#advisory-title-input", "Stage 1 Campfire Restrictions");
        await page.fill("#advisory-source-input", "San Isabel National Forest");
        await page.fill("#advisory-expires-input", "2032-09-30");
        await page.fill("#advisory-body-input", "Campfires allowed only inside developed steel fire rings.");
        await page.submit("#advisory-form");
        await page.until(
          'document.querySelectorAll("#advisory-list .advisory-item").length === 2',
          "both advisories rendered",
        );

        // 3. Upload a Markdown field manual via the UI.
        const manualContent = [
          "# Backcountry Winch & Tire Repair Manual",
          "",
          "- Tree saver strap rated >= 30,000 lb",
          "- Use snatch block on grades > 18°",
          "- Re-torque lug nuts after 25 mi (100 ft·lbf)",
          "",
        ].join("\n");

        await page.click("#document-new-toggle");
        await page.attachFile("#document-file-input", "winch-recovery-manual.md", manualContent, "text/markdown");
        await page.fill("#document-title-input", "Winch & Tire Field Manual");
        await page.submit("#document-upload-form");
        await page.until(
          'Array.from(document.querySelectorAll("#document-list .document-item")).some(el => el.textContent.includes("Winch & Tire Field Manual"))',
          "uploaded manual rendered",
        );

        // Reload page and verify WAL persistence, nav alert count (= 1 expired), EXPIRED vs ACTIVE badges, and byte-exact download.
        await page.reload();
        await page.waitForMapReady();

        await page.until(
          'document.querySelector("#rail-alert-count")?.textContent?.trim() === "1"',
          "nav alert badge reflects exactly 1 expired advisory",
        );

        await page.click('[data-view="reference"]');
        await page.until('document.querySelectorAll("#advisory-list .advisory-item").length === 2', "advisories reloaded");

        const advisoriesUI = await page.evaluate<Array<{ title: string; badge: string; expired: string }>>(`
          Array.from(document.querySelectorAll("#advisory-list .advisory-item")).map(li => ({
            title: li.querySelector("strong")?.textContent?.trim() ?? "",
            badge: li.querySelector(".advisory-badge")?.textContent?.trim() ?? "",
            expired: li.querySelector(".advisory-badge")?.dataset?.expired ?? "",
          }))
        `);
        assert.deepEqual(advisoriesUI, [
          { title: "CR-3 Early Snowdrift Closure", badge: "EXPIRED", expired: "true" },
          { title: "Stage 1 Campfire Restrictions", badge: "ACTIVE", expired: "false" },
        ]);

        const downloadHref = await page.evaluate<string>(
          'document.querySelector("#document-list .manual-download")?.getAttribute("href") ?? ""',
        );
        assert.match(downloadHref, /\/api\/user\/documents\/[^/]+\/download$/);

        const dlRes = await fetch(new URL(downloadHref, server.origin).href);
        assert.equal(dlRes.status, 200);
        assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");
        const downloadedText = await dlRes.text();
        assert.equal(downloadedText, manualContent, "Downloaded manual must match uploaded content byte-for-byte");

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    60000,
  );

  test(
    "Journey 4: operator token auth, live region acquire progress/logs, mid-run cancel, retry, and hot library import",
    async () => {
      const stubDir = makeWorkDir("acq-stub-");
      const stub = createDeterministicAcquireStub(stubDir, ensureTalusBinary());
      const server = await startTalusServer({
        operatorToken: "e2e-rig-operator-token-2026",
        acquireScript: stub.scriptPath,
      });
      const page = await browser.openPage({ width: 1440, height: 900 });
      try {
        const beforeLib = (await (await fetch(`${server.origin}/api/library`)).json()) as { entries: unknown[] };
        const initialArchiveCount = beforeLib.entries.length;

        await page.goto(server.baseURL);
        await page.waitForMapReady();

        // Navigate to Library, click Acquire on Moab -> opens Operator Token popover automatically.
        await page.click('[data-view="library"]');
        await page.until('Boolean(document.querySelector(\'[data-acquire-region="moab-se-utah"]\'))', "Moab catalog card ready");

        await page.click('[data-acquire-region="moab-se-utah"]');
        await page.until('Boolean(document.querySelector("#operator-token-panel"))', "operator token popover opened");

        await page.fill("#operator-token-input", server.operatorToken);
        await page.submit("#operator-token-panel");

        // Wait for stub script to enter Stage 2 and UI to show running progress.
        const readyDeadline = Date.now() + 8000;
        while (Date.now() < readyDeadline && !existsSync(stub.readyFile)) {
          await Bun.sleep(40);
        }
        assert.equal(existsSync(stub.readyFile), true, "Acquire stub must reach Stage 2");

        await page.until(
          'document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset?.jobStatus === "running"',
          "Moab job status running in UI",
        );
        const runningProgress = await page.evaluate<number>(
          'Number(document.querySelector(\'[data-region-id="moab-se-utah"] [role="progressbar"]\')?.getAttribute("aria-valuenow") ?? "0")',
        );
        assert.ok(runningProgress >= 35, `Expected running progress >= 35%, got ${runningProgress}`);

        // Open expandable live log tail and verify real subprocess lines stream into the UI.
        await page.click('[data-region-id="moab-se-utah"] .job-logs-toggle');
        await page.until(
          '(document.querySelector(\'[data-region-id="moab-se-utah"] .job-logs-tail\')?.textContent ?? "").includes("BLM Utah & SITLA")',
          "live job log tail streamed from backend",
        );

        // Cancel mid-run via UI and verify active library & packs remain 100% untouched.
        await page.click('[data-region-id="moab-se-utah"] .job-cancel-btn');
        await page.until(
          'document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset?.jobStatus === "canceled"',
          "job marked canceled in UI",
        );

        const midLib = (await (await fetch(`${server.origin}/api/library`)).json()) as { entries: unknown[] };
        assert.equal(midLib.entries.length, initialArchiveCount, "Canceled acquisition must leave library untouched");
        const midPacks = (await (await fetch(`${server.origin}/api/packs`)).json()) as {
          packs: Array<{ id: string }>;
        };
        assert.equal(
          midPacks.packs.some(p => p.id === "moab-se-utah"),
          false,
          "Canceled acquisition must not register partial pack",
        );

        // Switch stub to complete mode, click Retry in UI, and verify completion + hot import without server restart!
        writeFileSync(stub.modeFile, "complete");
        await page.click('[data-region-id="moab-se-utah"] .job-retry-btn');

        await page.until(
          'document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset?.jobStatus === "completed"',
          "retried Moab acquisition completed",
          20000,
        );
        await page.until(
          'document.querySelector(\'[data-region-id="moab-se-utah"]\')?.dataset?.installed === "true"',
          "Moab catalog card auto-refreshed to Installed",
          15000,
        );

        const afterLib = (await (await fetch(`${server.origin}/api/library`)).json()) as { entries: unknown[] };
        assert.equal(afterLib.entries.length, initialArchiveCount + 5, "Hot import must add all 5 Moab layers");
        const afterPacks = (await (await fetch(`${server.origin}/api/packs`)).json()) as {
          packs: Array<{ id: string; placeCount: number }>;
        };
        assert.equal(
          afterPacks.packs.some(p => p.id === "moab-se-utah" && p.placeCount === 2),
          true,
          "Hot import must register moab-se-utah trip pack without restart",
        );

        // Return to Map view and search the newly hot-imported Moab pack offline!
        await page.click('[data-view="map"]');
        await page.until(
          'Array.from(document.querySelectorAll("#search-pack option")).some(opt => opt.value === "moab-se-utah")',
          "moab-se-utah available in search pack selector",
        );
        await page.fill("#search-pack", "moab-se-utah");
        await page.fill("#search-input", "Delicate");
        await page.submit("#search-form");
        await page.until(
          'Array.from(document.querySelectorAll("#search-results .search-hit")).some(el => el.textContent.includes("Delicate Arch"))',
          "Delicate Arch searchable from hot-imported Moab pack",
        );

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
        await server.stop();
        rmWorkDir(stubDir);
      }
    },
    75000,
  );

  test(
    "Journey 5: mobile (390x844) responsive ergonomics, Vaul bottom sheet, and graceful Valhalla degradation",
    async () => {
      const closedRoutingPort = await getFreePort();
      const server = await startTalusServer({
        routingURL: `http://127.0.0.1:${closedRoutingPort}/status`,
      });
      const page = await browser.openPage({ width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        // Check zero horizontal overflow across all 4 mobile views.
        for (const view of ["map", "trips", "library", "reference"] as const) {
          await page.click(`[data-view="${view}"]`);
          await Bun.sleep(150);
          const metrics = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(`({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          })`);
          assert.ok(
            metrics.scrollWidth <= metrics.innerWidth,
            `Mobile view '${view}' overflowed horizontally: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
          );
        }

        // Return to Map view, open Vaul mobile Map Layers bottom sheet, verify grabber + working switch, and close.
        await page.click('[data-view="map"]');
        await page.click("#layers-toggle");
        await page.until(
          'document.querySelector("#layers-panel")?.dataset?.liquidSheet === "vaul"',
          "Vaul mobile bottom sheet mounted",
        );
        const sheetAudit = await page.evaluate<{ hasGrabber: boolean; switchCount: number }>(`({
          hasGrabber: Boolean(document.querySelector("#layers-panel .liquid-sheet-grabber")),
          switchCount: document.querySelectorAll('#layers-panel [role="switch"]').length,
        })`);
        assert.equal(sheetAudit.hasGrabber, true);
        assert.ok(sheetAudit.switchCount >= 3);

        await page.click('#layers-panel [role="switch"]');
        await page.click('#layers-panel [aria-label="Close layers"]');

        // Exercise Directions while Valhalla is unreachable -> clear error while map, search, and Field Notes keep working.
        await page.click("#route-toggle");
        await page.until('Boolean(document.querySelector("#route-form"))', "Directions form visible");
        await page.fill("#route-start", "-106.2925, 39.2508");
        await page.fill("#route-end", "-106.4250, 39.1605");
        await page.submit("#route-form");

        await page.until(
          'document.querySelector("#route-status")?.dataset?.error === "true"',
          "graceful routing error displayed",
        );
        const routeMsg = await page.evaluate<string>('document.querySelector("#route-status")?.textContent ?? ""');
        assert.match(routeMsg, /unreachable|unavailable/i);

        // Confirm offline search and Field Notes waypoint creation remain 100% operational.
        await page.fill("#search-input", "Leadville");
        await page.submit("#search-form");
        await page.until(
          'document.querySelectorAll("#search-results .search-hit").length > 0',
          "offline search still operational when routing is down",
        );

        await page.click('[data-view="trips"]');
        const wpHidden = await page.evaluate<boolean>('document.querySelector("#waypoint-form")?.hidden ?? true');
        if (wpHidden) await page.click("#waypoint-new-toggle");
        await page.fill("#waypoint-name", "Cabin Fallback Camp");
        await page.fill("#waypoint-coords", "-106.3100, 39.2400");
        await page.submit("#waypoint-form");
        await page.until(
          'Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(el => el.textContent.includes("Cabin Fallback Camp"))',
          "waypoint creation operational when routing is down",
        );

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    65000,
  );
});
