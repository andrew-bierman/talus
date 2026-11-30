import assert from "node:assert/strict";
import { test } from "bun:test";

// Serve Talus with the Florence demo archive and point CDP at an isolated Chrome session.
const base = Bun.env.TALUS_BROWSER_TEST_URL;
const fieldBase = Bun.env.TALUS_FIELD_TEST_URL;
const debuggerURL = Bun.env.TALUS_BROWSER_DEBUG_URL;

async function openCDPTab(debuggerOrigin, timeoutMs = 6000) {
  const newTab = await fetch(`${debuggerOrigin}/json/new?about:blank`, { method: "PUT" });
  assert.ok(newTab.ok, "Chrome must allow creating a tab in the isolated session");
  const tab = await newTab.json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let nextID = 0;
  const pending = new Map();
  const requests = new Set();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Network.requestWillBeSent") requests.add(message.params.request.url);
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timeout);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });

  function call(method, params = {}) {
    const id = ++nextID;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }

  async function until(expression, attempts = 120) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const value = await evaluate(expression);
      if (value) return value;
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  }

  async function closeTab() {
    socket.close();
    await fetch(`${debuggerOrigin}/json/close/${tab.id}`);
  }

  return { tab, requests, call, evaluate, until, closeTab };
}

test.skipIf(!base || !debuggerURL)("explore an archive with GPX and location", async () => {
  const origin = new URL(base).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 4000);

  const gpx = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="test">
    <wpt lat="43.77" lon="11.25"/>
    <rte><rtept lat="43.76" lon="11.24"/><rtept lat="43.78" lon="11.26"/></rte>
    <trk><trkseg><trkpt lat="43.77" lon="11.25"/><trkpt lat="43.76" lon="11.25"/></trkseg>
    <trkseg><trkpt lat="43.79" lon="11.27"/></trkseg></trk>
  </gpx>`;
  const status = selector => `document.querySelector(${JSON.stringify(selector)}).textContent`;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const setFile = (xml, name) => evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(xml)}], ${JSON.stringify(name)}, { type: "application/gpx+xml" }));
    const input = document.querySelector("#gpx-file");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change"));
  })()`);
  const geometries = source => evaluate(`window.testMap.getSource(${JSON.stringify(source)}).getData()
    .then(data => data.features.map(feature => feature.geometry))`);

  try {
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: base });
    await until('document.querySelector("#credit")?.hidden === false');
    await evaluate(`import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
      const addControl = Map.prototype.addControl;
      Map.prototype.addControl = function (...args) {
        window.testMap = this;
        return addControl.apply(this, args);
      };
    })`);
    await click("#archives button");
    await until('Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit").hidden === false');
    await setFile(gpx, "field.gpx");
    await until(`${status("#gpx-status")} === "field.gpx"`);
    const route = { type: "LineString", coordinates: [[11.24, 43.76], [11.26, 43.78]] };
    assert.deepEqual(await geometries("field-gpx"), [
      { type: "LineString", coordinates: [[11.25, 43.77], [11.25, 43.76]] },
      { type: "Point", coordinates: [11.27, 43.79] },
      route,
      { type: "Point", coordinates: [11.25, 43.77] },
    ]);
    assert.ok(Math.abs(await evaluate("testMap.getCenter().lng") - 11.255) < 0.001);
    await until('testMap.queryRenderedFeatures({ layers: ["gpx-line"] }).length > 0');
    assert.match(await evaluate(status("#field-coverage")), /outside the selected map/);

    await setFile('<gpx><wpt lat="90.1" lon="0"/></gpx>', "invalid.gpx");
    await until(`${status("#gpx-status")}.includes("invalid coordinate")`);
    assert.equal((await geometries("field-gpx")).length, 4);
    await setFile("<gpx><trk></gpx>", "broken.gpx");
    await until(`${status("#gpx-status")}.includes("valid GPX document")`);

    await click("#archives button");
    await until('Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit").hidden === false');
    assert.equal((await geometries("field-gpx")).length, 4);
    await click("#gpx-clear");
    assert.deepEqual(await geometries("field-gpx"), []);
    assert.equal(await evaluate(status("#field-coverage")), "");

    const permission = { permission: { name: "geolocation" }, origin };
    await call("Browser.setPermission", { ...permission, setting: "denied" });
    await click("#locate");
    await until(`${status("#location-status")}.includes("permission was denied")`);
    await call("Browser.setPermission", { ...permission, setting: "granted" });
    await call("Emulation.setGeolocationOverride", { latitude: 43.77, longitude: 11.25, accuracy: 8 });
    await click("#locate");
    await until(`${status("#location-status")}.includes("accuracy ±8 m")`);
    assert.deepEqual(await geometries("field-location"), [{ type: "Point", coordinates: [11.25, 43.77] }]);
    await click("#location-clear");
    assert.deepEqual(await geometries("field-location"), []);
    await evaluate(`navigator.geolocation.getCurrentPosition = success => {
      window.completeLocation = () => success({ coords: { latitude: 43.77, longitude: 11.25, accuracy: 8 } });
    }`);
    await click("#locate");
    await click("#location-clear");
    await evaluate("completeLocation()");
    assert.deepEqual(await geometries("field-location"), []);
    assert.equal(await evaluate(status("#location-status")), "");
    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    try {
      await call("Browser.setPermission", { permission: { name: "geolocation" }, origin, setting: "prompt" });
    } finally {
      await closeTab();
    }
  }
}, 45000);

test.skipIf(!fieldBase || !debuggerURL)("explore multi-layer terrain, imagery, search, GPX, coverage edge, and unavailable routing", async () => {
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: fieldBase });
    await until('document.querySelector("#credit")?.hidden === false');

    await evaluate(`import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
      const addControl = Map.prototype.addControl;
      Map.prototype.addControl = function (...args) {
        window.testMap = this;
        return addControl.apply(this, args);
      };
    })`);
    await evaluate('document.querySelector("#archives button.archive-select").click()');
    await until('Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit").hidden === false');

    // Verify capability pills and metadata/legal notices.
    const capStates = await evaluate(`Object.fromEntries(
      Array.from(document.querySelectorAll(".cap-pill")).map(el => [el.dataset.capability, el.dataset.state])
    )`);
    assert.equal(capStates.basemap, "ready");
    assert.equal(capStates.terrain, "ready");
    assert.equal(capStates.imagery, "ready");
    assert.equal(capStates.overlays, "ready");
    assert.equal(capStates.search, "ready");
    assert.equal(capStates.routing, "unconfigured");

    const notesText = await evaluate('Array.from(document.querySelectorAll(".access-note")).map(n => n.textContent).join(" | ")');
    assert.match(notesText, /MVUM/);
    assert.match(notesText, /Surface-management/);

    // Verify terrain opacity slider & aerial imagery toggle update MapLibre raster layers.
    const rasterControls = await evaluate(`(() => {
      const box = document.querySelector('input[data-raster-role="imagery"]');
      const before = box.checked;
      box.click();
      const slider = document.querySelector('input[data-opacity-role="terrain"]');
      slider.value = "65";
      slider.dispatchEvent(new Event("input"));
      const terrainLayer = window.testMap.getStyle().layers.find(l => l.type === "raster" && l.id.startsWith("raster-"));
      return {
        before,
        after: box.checked,
        hasRasterLayers: Boolean(terrainLayer),
      };
    })()`);
    assert.equal(rasterControls.before, false);
    assert.equal(rasterControls.after, true);
    assert.equal(rasterControls.hasRasterLayers, true);

    // Switch to Navigate tab and exercise offline place search, attribution, and fly-to pin.
    await evaluate('document.querySelector("#tab-navigate").click()');
    assert.equal(await evaluate('document.querySelector("#panel-navigate").hidden'), false);
    await evaluate(`(() => {
      const input = document.querySelector("#search-input");
      input.value = "Leadville";
      document.querySelector("#search-form").requestSubmit();
    })()`);
    await until('document.querySelectorAll("#search-results .search-hit").length > 0');
    assert.match(await evaluate('document.querySelector("#search-credit").textContent'), /OpenStreetMap/);
    await evaluate('document.querySelector("#search-results .search-hit").click()');
    await until('Boolean(window.testMap.getSource("field-search"))');
    const searchFeatures = await evaluate('window.testMap.getSource("field-search").getData().then(d => d.features.length)');
    assert.equal(searchFeatures, 1);

    // Load a Leadville GPX track alongside terrain, imagery, BLM, and MVUM.
    await evaluate('document.querySelector("#tab-notes").click()');
    const leadvilleGPX = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="talus">
      <trk><trkseg>
        <trkpt lat="39.2508" lon="-106.2925"/>
        <trkpt lat="39.2120" lon="-106.3550"/>
        <trkpt lat="39.1605" lon="-106.4250"/>
      </trkseg></trk>
    </gpx>`;
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(leadvilleGPX)}], "halfmoon.gpx", { type: "application/gpx+xml" }));
      const input = document.querySelector("#gpx-file");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change"));
    })()`);
    await until('document.querySelector("#gpx-status").textContent === "halfmoon.gpx"');

    // Exercise unavailable Valhalla routing cleanly without breaking explorer state.
    await evaluate('document.querySelector("#tab-navigate").click()');
    await evaluate(`(() => {
      document.querySelector("#route-start").value = "-106.2925, 39.2508";
      document.querySelector("#route-end").value = "-106.4250, 39.1605";
      document.querySelector("#route-form").requestSubmit();
    })()`);
    await until('document.querySelector("#route-status").dataset.error === "true"');
    assert.match(await evaluate('document.querySelector("#route-status").textContent'), /not configured|unavailable/i);
    assert.match(await evaluate('document.querySelector("#route-disclaimer").textContent'), /MVUM/);

    // Pan outside Leadville coverage bounds and verify coverage-edge feedback.
    await evaluate('void window.testMap.jumpTo({ center: [-107.25, 39.25], zoom: 11 })');
    await until('document.querySelector("#coverage-banner").hidden === false');
    assert.match(await evaluate('document.querySelector("#coverage-banner").textContent'), /Outside installed coverage/);

    // Verify zero non-local HTTP(S) requests occurred.
    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    await closeTab();
  }
}, 60000);

test.skipIf(!fieldBase || !debuggerURL)("exercise collapsible 4-tab drawer, Night Cabin theme, Field Notes store, Rig discovery, and cabin viewport", async () => {
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  const createdCleanupURLs = [];
  const sampleTrackGPX = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">
    <trk><trkseg><trkpt lat="39.2508" lon="-106.2925"/><trkpt lat="39.1905" lon="-106.3820"/></trkseg></trk>
  </gpx>`;

  // Check whether the live Go server exposes /api/user/* (merged branch) or needs an in-page contract stub.
  const probe = await fetch(`${origin}/api/user/waypoints`).catch(() => ({ status: 0 }));
  const liveUserStore = probe.status === 200;

  if (liveUserStore) {
    const wpRes = await fetch(`${origin}/api/user/waypoints`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Turquoise Lake Camp", lat: 39.2662, lon: -106.3725, notes: "Vault toilets, dry camp" }),
    });
    assert.ok(wpRes.ok, `POST /api/user/waypoints failed: ${wpRes.status}`);
    const wpList = await (await fetch(`${origin}/api/user/waypoints`)).json();
    for (const item of wpList.waypoints ?? []) {
      if (item.name === "Turquoise Lake Camp") createdCleanupURLs.push(`${origin}/api/user/waypoints/${encodeURIComponent(item.id)}`);
    }

    const trkRes = await fetch(`${origin}/api/user/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hagerman Pass Approach", gpx: sampleTrackGPX }),
    });
    assert.ok(trkRes.ok, `POST /api/user/tracks failed: ${trkRes.status}`);
    const trkList = await (await fetch(`${origin}/api/user/tracks`)).json();
    for (const item of trkList.tracks ?? []) {
      if (item.name === "Hagerman Pass Approach") createdCleanupURLs.push(`${origin}/api/user/tracks/${encodeURIComponent(item.id)}`);
    }

    const expAdv = await fetch(`${origin}/api/user/advisories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "FS Road 110 Seasonal Snow Drift",
        source: "Leadville Ranger District",
        body: "High-clearance 4x4 required above 10,800 ft.",
        expiresAt: "2020-05-01T00:00:00Z",
      }),
    });
    assert.ok(expAdv.ok, `POST expired advisory failed: ${expAdv.status}`);

    const actAdv = await fetch(`${origin}/api/user/advisories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Stage 1 Campfire Restrictions",
        source: "Lake County Sheriff",
        body: "Dispersed campfires prohibited outside developed rings.",
        expiresAt: "2032-10-01T00:00:00Z",
      }),
    });
    assert.ok(actAdv.ok, `POST active advisory failed: ${actAdv.status}`);

    const advList = await (await fetch(`${origin}/api/user/advisories`)).json();
    for (const item of advList.advisories ?? []) {
      if (item.title === "FS Road 110 Seasonal Snow Drift" || item.title === "Stage 1 Campfire Restrictions") {
        createdCleanupURLs.push(`${origin}/api/user/advisories/${encodeURIComponent(item.id)}`);
      }
    }
  }

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: fieldBase });
    await until('document.querySelector("#credit")?.hidden === false');

    await evaluate(`import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
      const addControl = Map.prototype.addControl;
      Map.prototype.addControl = function (...args) {
        window.testMap = this;
        return addControl.apply(this, args);
      };
    })`);
    await evaluate('document.querySelector("#archives button.archive-select").click()');
    await until('Boolean(window.testMap?.getLayer("waypoint-point")) && document.querySelector("#credit").hidden === false');

    if (!liveUserStore) {
      // Install in-page /api/user/* contract fixture when testing UI branch standalone before Go merge.
      await evaluate(`(() => {
        const state = {
          waypoints: [
            { id: "wp-1", name: "Turquoise Lake Camp", lat: 39.2662, lon: -106.3725, notes: "Vault toilets, dry camp", createdAt: "2026-11-29T18:00:00Z" },
          ],
          tracks: [
            { id: "trk-1", name: "Hagerman Pass Approach", gpx: ${JSON.stringify(sampleTrackGPX)}, bounds: [-106.382, 39.1905, -106.2925, 39.2508], points: 2, createdAt: "2026-11-29T18:05:00Z" },
          ],
          documents: [
            { id: "doc-1", title: "San Isabel MVUM Legend", filename: "mvum-legend.pdf", contentType: "application/pdf", bytes: 245760, createdAt: "2026-11-29T18:10:00Z" },
          ],
          advisories: [
            { id: "adv-1", title: "FS Road 110 Seasonal Snow Drift", source: "Leadville Ranger District", body: "High-clearance 4x4 required above 10,800 ft.", issuedAt: "2020-04-01T00:00:00Z", expiresAt: "2020-05-01T00:00:00Z", expired: true },
            { id: "adv-2", title: "Stage 1 Campfire Restrictions", source: "Lake County Sheriff", body: "Dispersed campfires prohibited outside developed rings.", issuedAt: "2026-11-01T00:00:00Z", expiresAt: "2032-10-01T00:00:00Z", expired: false },
          ],
        };
        const origFetch = window.fetch.bind(window);
        window.fetch = async (input, init = {}) => {
          const url = typeof input === "string" ? input : input.url;
          const path = new URL(url, location.origin).pathname;
          const method = (init.method || "GET").toUpperCase();
          const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
          if (path === "/api/user/waypoints" && method === "GET") return jsonRes({ waypoints: state.waypoints });
          if (path === "/api/user/waypoints" && method === "POST") {
            const b = JSON.parse(init.body);
            const created = { id: "wp-" + (state.waypoints.length + 1), ...b, createdAt: new Date().toISOString() };
            state.waypoints.unshift(created);
            return jsonRes(created, 201);
          }
          if (path.startsWith("/api/user/waypoints/") && method === "DELETE") {
            const id = decodeURIComponent(path.split("/").pop());
            state.waypoints = state.waypoints.filter(w => w.id !== id);
            return new Response(null, { status: 204 });
          }
          if (path === "/api/user/tracks" && method === "GET") return jsonRes({ tracks: state.tracks });
          if (path === "/api/user/documents" && method === "GET") return jsonRes({ documents: state.documents });
          if (path === "/api/user/advisories" && method === "GET") return jsonRes({ advisories: state.advisories });
          return origFetch(input, init);
        };
      })()`);
    }

    // 1. Toggle Daylight -> Night Cabin theme and verify CSS & MapLibre ground transition.
    await evaluate('document.querySelector("#theme-toggle").click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "night");
    assert.equal(await evaluate('localStorage.getItem("talus-theme")'), "night");
    assert.equal(await evaluate('window.testMap.getPaintProperty("ground", "background-color")'), "#121a17");

    // 2. Collapse & reopen the field drawer and verify full-bleed map expansion.
    await evaluate('document.querySelector("#drawer-toggle").click()');
    assert.equal(await evaluate('document.body.dataset.drawerCollapsed'), "true");
    assert.equal(await evaluate('document.querySelector("#drawer-reopen").hidden'), false);
    assert.equal(await evaluate('Math.round(document.querySelector(".explorer").getBoundingClientRect().width)'), 1440);
    await evaluate('document.querySelector("#drawer-reopen").click()');
    assert.equal(await evaluate('document.body.dataset.drawerCollapsed'), "false");

    // 3. Switch to Field Notes tab and verify advisories (EXPIRED + ACTIVE), waypoints, tracks, and manuals.
    await evaluate('document.querySelector("#tab-notes").click()');
    await until('document.querySelectorAll("#advisory-list .advisory-item").length >= 2');
    const badgeSummary = await evaluate(`Array.from(document.querySelectorAll("#advisory-list .advisory-badge"))
      .map(el => ({ text: el.textContent, expired: el.dataset.expired }))`);
    assert.ok(badgeSummary.some(b => b.text === "EXPIRED" && b.expired === "true"));
    assert.ok(badgeSummary.some(b => b.text === "ACTIVE" && b.expired === "false"));
    assert.equal(await evaluate('document.querySelector("#notes-badge").dataset.alert'), "true");

    // Create an interactive waypoint through the UI form and verify MapLibre marker + cleanup.
    await evaluate(`(() => {
      document.querySelector("#waypoint-name").value = "Halfmoon Trailhead";
      document.querySelector("#waypoint-coords").value = "-106.4250, 39.1605";
      document.querySelector("#waypoint-notes").value = "10,040 ft trailhead parking";
      document.querySelector("#waypoint-form").requestSubmit();
    })()`);
    await until('Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(b => b.textContent === "Halfmoon Trailhead")');
    const wpCoords = await evaluate('window.testMap.getSource("field-waypoints").getData().then(d => d.features.map(f => f.properties.name))');
    assert.ok(wpCoords.includes("Halfmoon Trailhead"));
    assert.ok(wpCoords.includes("Turquoise Lake Camp"));

    // Load saved track onto the map from the rig track list.
    await until('document.querySelectorAll("#saved-track-list .track-load-btn").length >= 1');
    await evaluate('document.querySelector("#saved-track-list .track-load-btn").click()');
    const trkFeats = await evaluate('window.testMap.getSource("field-gpx").getData().then(d => d.features.length)');
    assert.ok(trkFeats >= 1);

    if (!liveUserStore) {
      const dlHref = await evaluate('document.querySelector("#document-list .manual-download")?.getAttribute("href")');
      assert.equal(dlHref, "/api/user/documents/doc-1/download");
    }

    // Delete the newly created UI waypoint so live stores stay clean.
    await evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll("#waypoint-list .waypoint-item"));
      const card = cards.find(c => c.querySelector(".waypoint-fly")?.textContent === "Halfmoon Trailhead");
      card?.querySelector(".waypoint-delete")?.click();
    })()`);
    await until('!Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(b => b.textContent === "Halfmoon Trailhead")');

    // 4. Switch to Rig tab and verify discovery card + capability health matrix.
    await evaluate('document.querySelector("#tab-rig").click()');
    assert.equal(await evaluate('document.querySelector("#panel-rig").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#discovery-hostname").textContent'), "talus.local");
    assert.match(await evaluate('document.querySelector("#discovery-primary-url").textContent'), /^http:\/\//);
    assert.equal(await evaluate('document.querySelectorAll("#capability-matrix .matrix-cell").length'), 9);

    // 5. Verify responsive narrow/cabin touchscreen layout (390x844).
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await Bun.sleep(150);
    const mobileExplorerHeight = await evaluate('document.querySelector(".explorer").getBoundingClientRect().height');
    assert.ok(mobileExplorerHeight >= 350, `Expected prominent map height on narrow viewport, got ${mobileExplorerHeight}`);

    // Restore Daylight default in localStorage.
    await evaluate('document.querySelector("#theme-toggle").click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "day");

    // Verify zero non-local HTTP(S) requests occurred.
    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    for (const url of createdCleanupURLs) {
      await fetch(url, { method: "DELETE" }).catch(() => {});
    }
    await closeTab();
  }
}, 60000);
