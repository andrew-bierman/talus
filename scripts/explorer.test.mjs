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

  return { tab, socket, requests, call, evaluate, until, closeTab };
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

    await evaluate('document.querySelector("#theme-toggle").click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "night");
    assert.equal(await evaluate('localStorage.getItem("talus-theme")'), "night");
    assert.equal(await evaluate('window.testMap.getPaintProperty("ground", "background-color")'), "#121a17");

    await evaluate('document.querySelector("#drawer-toggle").click()');
    assert.equal(await evaluate('document.body.dataset.drawerCollapsed'), "true");
    assert.equal(await evaluate('document.querySelector("#drawer-reopen").hidden'), false);
    assert.equal(await evaluate('Math.round(document.querySelector(".explorer").getBoundingClientRect().width)'), 1440);
    await evaluate('document.querySelector("#drawer-reopen").click()');
    assert.equal(await evaluate('document.body.dataset.drawerCollapsed'), "false");

    await evaluate('document.querySelector("#tab-notes").click()');
    await until('document.querySelectorAll("#advisory-list .advisory-item").length >= 2');
    const badgeSummary = await evaluate(`Array.from(document.querySelectorAll("#advisory-list .advisory-badge"))
      .map(el => ({ text: el.textContent, expired: el.dataset.expired }))`);
    assert.ok(badgeSummary.some(b => b.text === "EXPIRED" && b.expired === "true"));
    assert.ok(badgeSummary.some(b => b.text === "ACTIVE" && b.expired === "false"));
    assert.equal(await evaluate('document.querySelector("#notes-badge").dataset.alert'), "true");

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

    await until('document.querySelectorAll("#saved-track-list .track-load-btn").length >= 1');
    await evaluate('document.querySelector("#saved-track-list .track-load-btn").click()');
    const trkFeats = await evaluate('window.testMap.getSource("field-gpx").getData().then(d => d.features.length)');
    assert.ok(trkFeats >= 1);

    if (!liveUserStore) {
      const dlHref = await evaluate('document.querySelector("#document-list .manual-download")?.getAttribute("href")');
      assert.equal(dlHref, "/api/user/documents/doc-1/download");
    }

    await evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll("#waypoint-list .waypoint-item"));
      const card = cards.find(c => c.querySelector(".waypoint-fly")?.textContent === "Halfmoon Trailhead");
      card?.querySelector(".waypoint-delete")?.click();
    })()`);
    await until('!Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(b => b.textContent === "Halfmoon Trailhead")');

    await evaluate('document.querySelector("#tab-rig").click()');
    assert.equal(await evaluate('document.querySelector("#panel-rig").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#discovery-hostname").textContent'), "talus.local");
    assert.match(await evaluate('document.querySelector("#discovery-primary-url").textContent'), /^http:\/\//);
    assert.equal(await evaluate('document.querySelectorAll("#capability-matrix .matrix-cell").length'), 9);

    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await Bun.sleep(150);
    const mobileExplorerHeight = await evaluate('document.querySelector(".explorer").getBoundingClientRect().height');
    assert.ok(mobileExplorerHeight >= 350, `Expected prominent map height on narrow viewport, got ${mobileExplorerHeight}`);

    await evaluate('document.querySelector("#theme-toggle").click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "day");

    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    for (const url of createdCleanupURLs) {
      await fetch(url, { method: "DELETE" }).catch(() => {});
    }
    await closeTab();
  }
}, 60000);

test.skipIf(!fieldBase || !debuggerURL)("exercise agency cartography, MVUM styling, Pack Slicer, Region Catalog, overland_4x4 sparkline, and GPS track recording", async () => {
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { socket, requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  const catalogProbe = await fetch(`${origin}/api/catalog`).catch(() => ({ status: 0 }));
  const liveCatalogAndPacks = catalogProbe.status === 200;
  const glyphProbe = await fetch(`${origin}/vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf`, { method: "HEAD" }).catch(() => ({ ok: false }));
  const liveGlyphs = Boolean(glyphProbe.ok);

  if (!liveGlyphs) {
    // Minimal spec-valid MapLibre glyphs protobuf: fontstack(1) { name(1)="Noto Sans Regular", range(2)="0-255" }
    const emptyStackBytes = Buffer.from([
      0x0a, 0x18,
      0x0a, 0x11, ...Buffer.from("Noto Sans Regular", "utf8"),
      0x12, 0x05, ...Buffer.from("0-255", "utf8"),
    ]).toString("base64");
    socket.addEventListener("message", ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.method !== "Fetch.requestPaused") return;
      const reqURL = msg.params.request.url;
      const unreplacedBraces = reqURL.includes("%7B") || reqURL.includes("{");
      call("Fetch.fulfillRequest", {
        requestId: msg.params.requestId,
        responseCode: unreplacedBraces ? 404 : 200,
        responseHeaders: [{ name: "Content-Type", value: "application/x-protobuf" }],
        body: unreplacedBraces ? "" : emptyStackBytes,
      }).catch(() => {});
    });
    await call("Fetch.enable", { patterns: [{ urlPattern: `${origin}/vendor/glyphs/*` }] });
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
    await until('Boolean(window.testMap?.getLayer("recorded-line")) && document.querySelector("#credit").hidden === false');

    const glyphStyleURL = await evaluate('window.testMap.getStyle().glyphs || ""');
    assert.ok(glyphStyleURL.includes("{fontstack}") && glyphStyleURL.includes("{range}"), `glyphs URL must preserve literal template braces: ${glyphStyleURL}`);
    assert.ok(!glyphStyleURL.includes("%7B") && !glyphStyleURL.includes("%7D"), `glyphs URL must not percent-encode template braces: ${glyphStyleURL}`);

    // 1. Verify agency-colored public lands legend + MVUM yearlong/seasonal layer styling.
    const cartographyState = await evaluate(`(() => {
      const swatches = Array.from(document.querySelectorAll("#cartography-legend [data-agency]")).map(el => el.dataset.agency);
      const mvumKeys = Array.from(document.querySelectorAll("#cartography-legend [data-mvum]")).map(el => el.dataset.mvum);
      const styleLayers = window.testMap.getStyle().layers;
      const landFill = styleLayers.find(l => l.type === "fill" && l.id.startsWith("overlay-"));
      const mvumSeasonal = styleLayers.find(l => l.type === "line" && l.id.endsWith("-seasonal"));
      const mvumCasing = styleLayers.find(l => l.type === "line" && l.id.endsWith("-casing") && l.id.startsWith("overlay-"));
      return {
        swatches,
        mvumKeys,
        hasAgencyExpression: Array.isArray(landFill?.paint?.["fill-color"]) && landFill.paint["fill-color"][0] === "case",
        hasSeasonalDash: Array.isArray(mvumSeasonal?.paint?.["line-dasharray"]),
        hasMVUMCasing: Boolean(mvumCasing),
      };
    })()`);
    assert.deepEqual(cartographyState.swatches, ["blm", "usfs", "nps", "state", "private"]);
    assert.deepEqual(cartographyState.mvumKeys, ["yearlong", "seasonal"]);
    assert.equal(cartographyState.hasAgencyExpression, true);
    assert.equal(cartographyState.hasSeasonalDash, true);
    assert.equal(cartographyState.hasMVUMCasing, true);

    // Install contract stubs only for backend slices not yet live on this server instance.
    await evaluate(`(() => {
      const liveCatalog = ${JSON.stringify(liveCatalogAndPacks)};
      const sliced = [
        {
          id: "leadville-default",
          name: "Leadville Pilot Pack",
          bounds: [-106.55, 39.13, -106.14, 39.4],
          bytes: 2990379,
          placeCount: 133,
          manifestUrl: "/trip-pack/manifest.json",
          createdAt: "2026-11-30T00:00:00Z",
          signed: false,
        },
      ];
      const regions = [
        {
          id: "leadville-central-rockies",
          name: "Leadville & Central Rockies",
          subtitle: "Mosquito Pass, Twin Lakes, Mount Elbert & Collegiate Peaks",
          bounds: [-106.65, 38.8, -105.95, 39.55],
          estimatedBytes: 185000000,
          installed: true,
          installedLayers: ["basemap", "terrain", "imagery", "land-management", "mvum"],
          datasets: [
            { role: "basemap", title: "Protomaps OSM", estimatedBytes: 42000000, source: "https://protomaps.com", license: "ODbL-1.0", installed: true },
            { role: "land-management", title: "BLM SMA", estimatedBytes: 28000000, source: "https://gis.blm.gov", license: "Public domain", installed: true },
            { role: "mvum", title: "USFS MVUM", estimatedBytes: 12000000, source: "https://apps.fs.usda.gov", license: "Public domain", installed: true },
          ],
          recipeCommand: "scripts/prepare-region.sh --region leadville-central-rockies",
        },
        {
          id: "san-juans-alpine-loop",
          name: "San Juan Mountains & Alpine Loop",
          subtitle: "Ouray, Silverton, Telluride, Engineer & Cinnamon Pass",
          bounds: [-107.95, 37.75, -107.25, 38.15],
          estimatedBytes: 240000000,
          installed: false,
          installedLayers: [],
          datasets: [
            { role: "basemap", title: "Protomaps OSM", estimatedBytes: 58000000, source: "https://protomaps.com", license: "ODbL-1.0", installed: false },
            { role: "contours", title: "USGS 3DEP Contours", estimatedBytes: 45000000, source: "https://www.usgs.gov", license: "Public domain", installed: false },
          ],
          recipeCommand: "scripts/prepare-region.sh --region san-juans-alpine-loop",
        },
        {
          id: "moab-se-utah",
          name: "Moab & Canyonlands Rim",
          subtitle: "White Rim, Lockhart Basin & La Sal Mountains",
          bounds: [-109.95, 38.3, -109.15, 38.9],
          estimatedBytes: 310000000,
          installed: false,
          installedLayers: [],
          datasets: [],
          recipeCommand: "scripts/prepare-region.sh --region moab-se-utah",
        },
      ];
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        const path = new URL(url, location.origin).pathname;
        const method = (init.method || "GET").toUpperCase();
        const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

        if (!liveCatalog) {
          if (path === "/api/packs" && method === "GET") return jsonRes({ packs: sliced });
          if (path === "/api/packs/slice" && method === "POST") {
            const body = JSON.parse(init.body);
            const created = {
              id: "slice-" + (sliced.length + 1),
              name: body.name,
              bounds: body.bbox || [-106.48, 39.15, -106.25, 39.3],
              bytes: 1420000,
              placeCount: 24,
              manifestUrl: "/packs/slice-2/manifest.json",
              createdAt: new Date().toISOString(),
              signed: false,
            };
            sliced.unshift(created);
            return jsonRes(created, 201);
          }
          if (path === "/api/catalog" && method === "GET") return jsonRes({ regions });
        }

        // Mock overland_4x4 route response with elevationProfile when local Valhalla is unconfigured.
        if (path === "/api/route" && method === "POST") {
          const reqBody = JSON.parse(init.body);
          if (reqBody.costing === "overland_4x4") {
            return jsonRes({
              costing: "overland_4x4",
              profileNote: "Valhalla high-clearance 4x4 unpaved preference on OpenStreetMap tracks.",
              waypoints: reqBody.waypoints,
              geometry: {
                type: "LineString",
                coordinates: [[-106.2925, 39.2508], [-106.245, 39.268], [-106.185, 39.2815]],
              },
              bounds: [-106.2925, 39.2508, -106.185, 39.2815],
              distanceKm: 14.6,
              distanceMeters: 14600,
              durationSeconds: 2340,
              elevationProfile: [
                { distanceKm: 0, elevationM: 3094 },
                { distanceKm: 4.8, elevationM: 3390 },
                { distanceKm: 9.6, elevationM: 3740 },
                { distanceKm: 14.6, elevationM: 4018 },
              ],
              maneuvers: [
                { instruction: "Head east on East 7th Street toward Mosquito Pass.", distanceKm: 14.6, durationSeconds: 2340 },
              ],
              withinMapBounds: true,
              disclaimer: "OpenStreetMap routing does not enforce USFS MVUM seasonal dates or closures.",
            });
          }
        }
        return origFetch(input, init);
      };
    })()`);

    // 2. Exercise Rig Region Catalog + Pack Slicer + Map BBox Preview.
    await evaluate('document.querySelector("#tab-rig").click()');
    await until('document.querySelectorAll("#catalog-list .catalog-card").length >= 3');

    await evaluate('document.querySelector("#catalog-list .catalog-preview-btn").click()');
    await until('document.querySelector("#preview-banner").hidden === false');
    const previewPolys = await evaluate('window.testMap.getSource("field-preview").getData().then(d => d.features.length)');
    assert.equal(previewPolys, 1);

    // Slice current Leadville viewport into a named pack.
    await evaluate('void window.testMap.jumpTo({ center: [-106.32, 39.24], zoom: 12.5 })');
    await evaluate(`(() => {
      document.querySelector("#slice-mode").value = "viewport";
      document.querySelector("#slice-mode").dispatchEvent(new Event("change"));
      document.querySelector("#slice-name").value = "Halfmoon Weekend Slice";
      document.querySelector("#pack-slice-form").requestSubmit();
    })()`);
    await until('Array.from(document.querySelectorAll("#sliced-pack-list .pack-item strong")).some(el => el.textContent === "Halfmoon Weekend Slice")');

    // 3. Exercise overland_4x4 routing + inline SVG elevation profile sparkline.
    await evaluate('document.querySelector("#tab-navigate").click()');
    await evaluate(`(() => {
      document.querySelector("#route-costing").value = "overland_4x4";
      document.querySelector("#route-start").value = "-106.2925, 39.2508";
      document.querySelector("#route-end").value = "-106.1850, 39.2815";
      document.querySelector("#route-form").requestSubmit();
    })()`);
    await until('document.querySelector("#route-elevation").hidden === false');
    const sparklineCheck = await evaluate(`({
      paths: document.querySelectorAll("#route-elevation-svg path").length,
      stats: document.querySelector("#route-elevation-stats").textContent,
    })`);
    assert.equal(sparklineCheck.paths, 2);
    assert.match(sparklineCheck.stats, /\+924 m/);

    // 4. Exercise Live GPS Breadcrumb Recording -> Save Recorded GPX.
    await evaluate('document.querySelector("#tab-notes").click()');
    await evaluate(`(() => {
      let watchCb;
      navigator.geolocation.watchPosition = success => {
        watchCb = success;
        return 77;
      };
      navigator.geolocation.clearWatch = () => {};
      window.emitTestGPS = (lon, lat, alt) => watchCb?.({
        coords: { longitude: lon, latitude: lat, altitude: alt, accuracy: 5 },
        timestamp: Date.now(),
      });
    })()`);
    await evaluate('document.querySelector("#record-track-btn").click()');
    await evaluate('window.emitTestGPS(-106.2925, 39.2508, 3095)');
    await evaluate('window.emitTestGPS(-106.3050, 39.2440, 3060)');
    await evaluate('window.emitTestGPS(-106.3190, 39.2360, 3035)');
    await until('document.querySelector("#record-track-status").textContent.includes("3 pts")');

    const recordedGeoms = await evaluate('window.testMap.getSource("field-recorded").getData().then(d => d.features.map(f => f.geometry.type))');
    assert.ok(recordedGeoms.includes("LineString"));

    await evaluate('document.querySelector("#record-track-name").value = "Arkansas Valley Breadcrumb"');
    await evaluate('document.querySelector("#record-save-btn").click()');
    await until('document.querySelector("#gpx-status").textContent === "Arkansas Valley Breadcrumb.gpx"');

    // Clean up any persisted track if running against live /api/user/tracks.
    const trksResp = await fetch(`${origin}/api/user/tracks`).catch(() => null);
    if (trksResp?.ok) {
      const trksJson = await trksResp.json();
      for (const item of trksJson.tracks ?? []) {
        if (item.name === "Arkansas Valley Breadcrumb") {
          await fetch(`${origin}/api/user/tracks/${encodeURIComponent(item.id)}`, { method: "DELETE" }).catch(() => {});
        }
      }
    }

    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    await closeTab();
  }
}, 60000);
