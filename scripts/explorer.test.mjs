import assert from "node:assert/strict";
import { test } from "bun:test";

// Serve Talus with the Florence demo archive and point CDP at an isolated Chrome session.
const base = Bun.env.TALUS_BROWSER_TEST_URL;
const debuggerURL = Bun.env.TALUS_BROWSER_DEBUG_URL;

test.skipIf(!base || !debuggerURL)("explore an archive with GPX and location", async () => {
  const origin = new URL(base).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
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
    const { resolve, reject, timeout } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timeout);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  function call(method, params = {}) {
    const id = ++nextID;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 4000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }
  async function until(expression) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await evaluate(expression);
      if (value) return value;
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  }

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
    await until('window.testMap?.getLayer("gpx-line") && document.querySelector("#credit").hidden === false');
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
    await until('window.testMap?.getLayer("gpx-line") && document.querySelector("#credit").hidden === false');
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
      socket.close();
      await fetch(`${debuggerOrigin}/json/close/${tab.id}`);
    }
  }
}, 45000);

const fieldBase = Bun.env.TALUS_FIELD_TEST_URL;

test.skipIf(!fieldBase || !debuggerURL)("explore multi-layer terrain, imagery, search, GPX, coverage edge, and unavailable routing", async () => {
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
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
    const { resolve, reject, timeout } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timeout);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  function call(method, params = {}) {
    const id = ++nextID;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 6000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }
  async function until(expression) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const value = await evaluate(expression);
      if (value) return value;
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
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

    // Verify terrain & aerial imagery toggles update MapLibre raster layer visibility.
    const imageryToggled = await evaluate(`(() => {
      const box = document.querySelector('input[data-raster-role="imagery"]');
      const before = box.checked;
      box.click();
      const rasterLayer = window.testMap.getStyle().layers.find(l => l.type === "raster" && l.id.startsWith("raster-"));
      return { before, after: box.checked, hasRasterLayers: Boolean(rasterLayer) };
    })()`);
    assert.equal(imageryToggled.before, false);
    assert.equal(imageryToggled.after, true);
    assert.equal(imageryToggled.hasRasterLayers, true);

    // Exercise offline place search, attribution, and fly-to pin.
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
    socket.close();
    await fetch(`${debuggerOrigin}/json/close/${tab.id}`);
  }
}, 60000);
