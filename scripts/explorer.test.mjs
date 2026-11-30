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
