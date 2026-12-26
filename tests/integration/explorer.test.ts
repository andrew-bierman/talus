import assert from "node:assert/strict";
import { test } from "bun:test";

// Serve Talus with the Florence demo archive and point CDP at an isolated Chrome session.
const base = Bun.env.TALUS_BROWSER_TEST_URL;
const fieldBase = Bun.env.TALUS_FIELD_TEST_URL;
const debuggerURL = Bun.env.TALUS_BROWSER_DEBUG_URL;

// With no variables set these tests skip on purpose. A partial setup is a mistake, and skipping would hide it.
if (Boolean(debuggerURL) !== Boolean(base || fieldBase)) {
  throw new Error(
    "explorer.test.ts needs TALUS_BROWSER_DEBUG_URL together with TALUS_BROWSER_TEST_URL and/or TALUS_FIELD_TEST_URL; only part of that is set",
  );
}

interface CDPTabInfo {
  id: string;
  webSocketDebuggerUrl: string;
}

interface CDPMessage {
  id?: number;
  method?: string;
  params?: {
    request?: {
      url?: string;
    };
  };
  error?: {
    message: string;
  };
  result?: unknown;
}

interface CDPRuntimeResult<T> {
  exceptionDetails?: {
    exception?: {
      description?: string;
    };
  };
  result: {
    value: T;
  };
}

interface PendingCDPCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface CDPTabSession {
  tab: CDPTabInfo;
  socket: WebSocket;
  requests: Set<string>;
  call: <R = unknown>(method: string, params?: Record<string, unknown>) => Promise<R>;
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  until: <T = unknown>(expression: string, attempts?: number) => Promise<T>;
  closeTab: () => Promise<void>;
}

async function openCDPTab(debuggerOrigin: string, timeoutMs = 10000): Promise<CDPTabSession> {
  const newTab = await fetch(`${debuggerOrigin}/json/new?about:blank`, { method: "PUT" });
  assert.ok(newTab.ok, "Chrome must allow creating a tab in the isolated session");
  const tab = (await newTab.json()) as CDPTabInfo;
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise<Event>((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let nextID = 0;
  const pending = new Map<number, PendingCDPCall>();
  const requests = new Set<string>();
  socket.addEventListener("message", ({ data }: MessageEvent) => {
    const message = JSON.parse(String(data)) as CDPMessage;
    if (message.method === "Network.requestWillBeSent" && message.params?.request?.url) {
      requests.add(message.params.request.url);
    }
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timeout);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });

  function call<R = unknown>(method: string, params: Record<string, unknown> = {}): Promise<R> {
    const id = ++nextID;
    return new Promise<R>((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, {
        resolve: value => resolve(value as R),
        reject,
        timeout,
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await call<CDPRuntimeResult<T>>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? expression);
    }
    return result.result.value;
  }

  async function until<T = unknown>(expression: string, attempts = 220): Promise<T> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const value = await evaluate<T>(expression);
      if (value) return value;
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  }

  async function closeTab(): Promise<void> {
    socket.close();
    await fetch(`${debuggerOrigin}/json/close/${tab.id}`);
  }

  return { tab, socket, requests, call, evaluate, until, closeTab };
}

async function captureTestMap(
  evaluate: CDPTabSession["evaluate"],
  until: CDPTabSession["until"],
): Promise<void> {
  await evaluate(`import("/vendor/maplibre-gl.mjs").then(({ Map }) => {
    const addControl = Map.prototype.addControl;
    Map.prototype.addControl = function (...args) {
      window.testMap = this;
      return addControl.apply(this, args);
    };
  })`);
  await evaluate('document.querySelector("#archives button.archive-select").click()');
  await until('Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit")?.hidden === false');
}

test.skipIf(!base || !debuggerURL)("explore an archive with GPX and location", async () => {
  if (!base || !debuggerURL) return;
  const origin = new URL(base).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 10000);

  const gpx = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="test">
    <wpt lat="43.77" lon="11.25"/>
    <rte><rtept lat="43.76" lon="11.24"/><rtept lat="43.78" lon="11.26"/></rte>
    <trk><trkseg><trkpt lat="43.77" lon="11.25"/><trkpt lat="43.76" lon="11.25"/></trkseg>
    <trkseg><trkpt lat="43.79" lon="11.27"/></trkseg></trk>
  </gpx>`;
  const status = (selector: string): string => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;
  const click = (selector: string): Promise<unknown> => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const setFile = (xml: string, name: string): Promise<unknown> => evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(xml)}], ${JSON.stringify(name)}, { type: "application/gpx+xml" }));
    const input = document.querySelector("#gpx-file");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const geometries = (source: string): Promise<unknown[]> => evaluate<unknown[]>(`window.testMap.getSource(${JSON.stringify(source)}).getData()
    .then(data => data.features.map(feature => feature.geometry))`);

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: base });
    await until('document.querySelector("#credit")?.hidden === false');
    await captureTestMap(evaluate, until);

    await click('[data-view="trips"]');
    await until('Boolean(document.querySelector("#gpx-file"))');
    await setFile(gpx, "field.gpx");
    await until(`${status("#gpx-status")} === "field.gpx"`);
    const route = { type: "LineString", coordinates: [[11.24, 43.76], [11.26, 43.78]] };
    assert.deepEqual(await geometries("field-gpx"), [
      { type: "LineString", coordinates: [[11.25, 43.77], [11.25, 43.76]] },
      { type: "Point", coordinates: [11.27, 43.79] },
      route,
      { type: "Point", coordinates: [11.25, 43.77] },
    ]);
    assert.ok(Math.abs((await evaluate<number>("testMap.getCenter().lng")) - 11.255) < 0.001);
    await until('testMap.queryRenderedFeatures({ layers: ["gpx-line"] }).length > 0');
    assert.match(await evaluate<string>(status("#field-coverage")), /outside the selected map/);

    await setFile('<gpx><wpt lat="90.1" lon="0"/></gpx>', "invalid.gpx");
    await until(`${status("#gpx-status")}.includes("invalid coordinate")`);
    assert.equal((await geometries("field-gpx")).length, 4);
    await setFile("<gpx><trk></gpx>", "broken.gpx");
    await until(`${status("#gpx-status")}.includes("valid GPX document")`);

    await click("#archives button.archive-select");
    await until('Boolean(window.testMap?.getLayer("gpx-line")) && document.querySelector("#credit")?.hidden === false');
    assert.equal((await geometries("field-gpx")).length, 4);
    await click("#gpx-clear");
    assert.deepEqual(await geometries("field-gpx"), []);
    assert.equal(await evaluate(status("#field-coverage")), "");

    await click('[data-view="map"]');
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
  if (!fieldBase || !debuggerURL) return;
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: fieldBase });
    await until('document.querySelector("#credit")?.hidden === false');
    await captureTestMap(evaluate, until);

    // Anti-slop cockpit invariants: full-bleed map, single rail health dot (no 9-pill top bar),
    // and zero expanded disclaimer blocks cluttering the layer list until ⓘ is clicked.
    const cockpitLayout = await evaluate<{
      capPills: number;
      healthDot: string;
      mapWidth: number;
      defaultDisclaimers: number;
    }>(`({
      capPills: document.querySelectorAll(".cap-pill").length,
      healthDot: document.querySelector("#health-dot")?.dataset.health ?? "",
      mapWidth: Math.round(document.querySelector("#map").getBoundingClientRect().width),
      defaultDisclaimers: document.querySelectorAll("#layers-panel .layer-info").length,
    })`);
    assert.equal(cockpitLayout.capPills, 0, "Top 9-pill status bar must not exist");
    assert.ok(["ok", "warn"].includes(cockpitLayout.healthDot), `Unexpected #health-dot state: ${cockpitLayout.healthDot}`);
    assert.ok(cockpitLayout.mapWidth >= 1380, `Map must fill cockpit width beside 52px rail, got ${cockpitLayout.mapWidth}`);
    assert.equal(cockpitLayout.defaultDisclaimers, 0, "Layer disclaimers must stay tucked behind ⓘ until requested");

    // Open compact Layers popover and verify ⓘ provenance + legal-access disclosure on BLM & MVUM.
    await evaluate('document.querySelector("#layers-toggle").click()');
    assert.equal(await evaluate('document.querySelector("#layers-panel").hidden'), false);
    await evaluate('Array.from(document.querySelectorAll("#overlay-list .layer-info-btn")).forEach(btn => btn.click())');
    const notesText = await evaluate<string>('Array.from(document.querySelectorAll("#overlay-list .layer-info")).map(n => n.textContent).join(" | ")');
    assert.match(notesText, /MVUM/);
    assert.match(notesText, /Surface-management|Public Domain/);

    // Verify custom imagery Switch & terrain opacity Slider update MapLibre raster layers.
    const rasterControls = await evaluate<{ before: boolean; after: boolean; rasterCount: number }>(`(() => {
      const toggle = document.querySelector('[role="switch"][data-raster-role="imagery"]');
      const before = toggle.getAttribute("aria-checked") === "true";
      toggle.click();
      const slider = document.querySelector('input[data-opacity-role="terrain"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(slider, "65");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      const rasterLayers = window.testMap.getStyle().layers.filter(l => l.type === "raster" && l.id.startsWith("raster-"));
      return {
        before,
        after: toggle.getAttribute("aria-checked") === "true",
        rasterCount: rasterLayers.length,
      };
    })()`);
    assert.equal(rasterControls.before, false);
    assert.equal(rasterControls.after, true);
    assert.ok(rasterControls.rasterCount >= 2);

    // Exercise floating Search omnibox, attribution, and fly-to pin.
    await evaluate(`(() => {
      const input = document.querySelector("#search-input");
      input.value = "Leadville";
      document.querySelector("#search-form").requestSubmit();
    })()`);
    await until('document.querySelectorAll("#search-results .search-hit").length > 0');
    assert.match(await evaluate<string>('document.querySelector("#search-credit").textContent'), /OpenStreetMap/);
    await evaluate('document.querySelector("#search-results .search-hit").click()');
    await until('Boolean(window.testMap.getSource("field-search"))');
    const searchFeatures = await evaluate('window.testMap.getSource("field-search").getData().then(d => d.features.length)');
    assert.equal(searchFeatures, 1);

    // Load a Leadville GPX track via Trips & packs alongside terrain, imagery, BLM, and MVUM.
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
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
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await until('document.querySelector("#gpx-status").textContent === "halfmoon.gpx"');

    // Return to Map cockpit, open Route planner, and exercise unavailable Valhalla routing cleanly.
    await evaluate('document.querySelector(\'[data-view="map"]\').click()');
    await evaluate('document.querySelector("#route-toggle").click()');
    await until('Boolean(document.querySelector("#route-form"))');
    await evaluate(`(() => {
      document.querySelector("#route-start").value = "-106.2925, 39.2508";
      document.querySelector("#route-end").value = "-106.4250, 39.1605";
      document.querySelector("#route-form").requestSubmit();
    })()`);
    await until('document.querySelector("#route-status").dataset.error === "true"');
    assert.match(await evaluate<string>('document.querySelector("#route-status").textContent'), /not configured|unavailable/i);
    assert.match(await evaluate<string>('document.querySelector("#route-disclaimer").textContent'), /MVUM/);

    // Pan outside Leadville coverage bounds and verify coverage-edge feedback.
    await evaluate('void window.testMap.jumpTo({ center: [-107.25, 39.25], zoom: 11 })');
    await until('document.querySelector("#coverage-banner").hidden === false');
    assert.match(await evaluate<string>('document.querySelector("#coverage-banner").textContent'), /Outside installed coverage/);

    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    await closeTab();
  }
}, 60000);

test.skipIf(!fieldBase || !debuggerURL)("exercise 4-view rail workspace, Night Cabin dark controls, Trips & Reference views, and cabin viewport", async () => {
  if (!fieldBase || !debuggerURL) return;
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  const createdCleanupURLs: string[] = [];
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
    const wpList = (await (await fetch(`${origin}/api/user/waypoints`)).json()) as {
      waypoints?: Array<{ id: string; name: string }>;
    };
    for (const item of wpList.waypoints ?? []) {
      if (item.name === "Turquoise Lake Camp") createdCleanupURLs.push(`${origin}/api/user/waypoints/${encodeURIComponent(item.id)}`);
    }

    const trkRes = await fetch(`${origin}/api/user/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hagerman Pass Approach", gpx: sampleTrackGPX }),
    });
    assert.ok(trkRes.ok, `POST /api/user/tracks failed: ${trkRes.status}`);
    const trkList = (await (await fetch(`${origin}/api/user/tracks`)).json()) as {
      tracks?: Array<{ id: string; name: string }>;
    };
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

    const advList = (await (await fetch(`${origin}/api/user/advisories`)).json()) as {
      advisories?: Array<{ id: string; title: string }>;
    };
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
    await captureTestMap(evaluate, until);

    // Switch to Night Cabin via theme toggle and verify dark MapLibre glass controls + 100% edge-to-edge map canvas.
    await evaluate('document.querySelector(\'#theme-toggle [data-value="night"]\').click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "night");
    assert.equal(await evaluate('localStorage.getItem("talus-theme")'), "night");
    assert.equal(await evaluate('window.testMap.getPaintProperty("ground", "background-color")'), "#08090c");
    assert.equal(await evaluate('Math.round(document.querySelector("#map").getBoundingClientRect().width) === window.innerWidth'), true);
    const ctrlBg = await evaluate<string>('getComputedStyle(document.querySelector(".maplibregl-ctrl-group")).backgroundColor');
    const rgb = (ctrlBg.match(/\d+/g) || []).slice(0, 3).map(Number);
    assert.ok(rgb.length === 3 && rgb.every(channel => channel < 45), `Expected dark MapLibre control surface in Night Cabin, got ${ctrlBg}`);

    // Verify expired advisory alert count badge on Reference rail icon.
    await until('Number(document.querySelector("#rail-alert-count")?.textContent || "0") >= 1');

    // Open Trips & packs view: create waypoint, verify map marker, load saved track, delete waypoint.
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
    await until('Boolean(document.querySelector("#waypoint-form"))');
    await evaluate(`(() => {
      document.querySelector("#waypoint-name").value = "Halfmoon Trailhead";
      document.querySelector("#waypoint-coords").value = "-106.4250, 39.1605";
      document.querySelector("#waypoint-notes").value = "10,040 ft trailhead parking";
      document.querySelector("#waypoint-form").requestSubmit();
    })()`);
    await until('Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(b => b.textContent.includes("Halfmoon Trailhead"))');
    const wpNames = await evaluate<string[]>('window.testMap.getSource("field-waypoints").getData().then(d => d.features.map(f => f.properties.name))');
    assert.ok(wpNames.includes("Halfmoon Trailhead"));
    assert.ok(wpNames.includes("Turquoise Lake Camp"));

    await until('document.querySelectorAll("#saved-track-list .track-load-btn").length >= 1');
    await evaluate('document.querySelector("#saved-track-list .track-load-btn").click()');
    const trkFeats = await evaluate<number>('window.testMap.getSource("field-gpx").getData().then(d => d.features.length)');
    assert.ok(trkFeats >= 1);

    await evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll("#waypoint-list .waypoint-item"));
      const card = cards.find(c => c.querySelector(".waypoint-fly")?.textContent.includes("Halfmoon Trailhead"));
      card?.querySelector("[data-delete-waypoint]")?.click();
    })()`);
    await until('Boolean(document.querySelector("[data-confirm-delete-waypoint]"))');
    await evaluate('document.querySelector("[data-confirm-delete-waypoint]").click()');
    await until('!Array.from(document.querySelectorAll("#waypoint-list .waypoint-fly")).some(b => b.textContent.includes("Halfmoon Trailhead"))');

    // Open Field reference & rig view: verify advisories, rig discovery, and 10-row engine health table.
    await evaluate('document.querySelector(\'[data-view="reference"]\').click()');
    await until('document.querySelectorAll("#advisory-list .advisory-item").length >= 2');
    const badgeSummary = await evaluate<Array<{ text: string | null; expired?: string }>>(`Array.from(document.querySelectorAll("#advisory-list .advisory-badge"))
      .map(el => ({ text: el.textContent, expired: el.dataset.expired }))`);
    assert.ok(badgeSummary.some(b => b.text === "EXPIRED" && b.expired === "true"));
    assert.ok(badgeSummary.some(b => b.text === "ACTIVE" && b.expired === "false"));
    assert.equal(await evaluate('document.querySelector("#discovery-hostname").textContent'), "talus.local");
    assert.match(await evaluate<string>('document.querySelector("#discovery-primary-url").textContent'), /^http:\/\//);
    assert.equal(await evaluate('document.querySelectorAll("#capability-matrix tr[data-capability-cell]").length'), 10);
    // This rig sets no TALUS_OLLAMA_URL, so the assistant reports unconfigured and its panel stays hidden.
    assert.equal(await evaluate('document.querySelector(\'tr[data-capability-cell="assistant"]\').dataset.state'), "unconfigured");
    assert.equal(await evaluate('document.querySelector("#assistant-section")'), null);

    // Return to Map view and verify full-bleed responsive cabin viewport (390x844) + Vaul iOS draggable Liquid Glass sheet + SVG refraction defs.
    await evaluate('document.querySelector(\'[data-view="map"]\').click()');
    assert.equal(await evaluate('document.querySelectorAll("#talus-liquid-glass-defs filter").length'), 3);
    assert.equal(await evaluate('Boolean(document.querySelector(\'[data-layout-id="workspace-nav-pill"]\'))'), true);
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await Bun.sleep(180);
    const mobileAudit = await evaluate<{
      mapHeight: number;
      scrollWidth: number;
      railHudOverlap: boolean;
      railScaleOverlap: boolean;
      railZoomOverlap: boolean;
      hudScaleOverlap: boolean;
      searchRegionOverlap: boolean;
      terrain3dZoomOverlap: boolean;
      terrain3dSearchOverlap: boolean;
    }>(`(() => {
      const box = el => {
        if (!el || el.hidden) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      };
      const overlaps = (a, b) => Boolean(a && b && a.w > 0 && b.w > 0 && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
      const search = box(document.querySelector("#search-form"));
      const regionBtn = box(document.querySelector("#region-popover-toggle"));
      const terrain3dBtn = box(document.querySelector("#terrain-3d-toggle"));
      const rail = box(document.querySelector('nav[aria-label="Workspace"] > div'));
      const hud = box(document.querySelector("#units-toggle")?.closest(".glass-capsule"));
      const scale = box(document.querySelector(".maplibregl-ctrl-bottom-left"));
      const zoom = box(document.querySelector(".maplibregl-ctrl-bottom-right"));
      return {
        mapHeight: document.querySelector("#map").getBoundingClientRect().height,
        scrollWidth: document.documentElement.scrollWidth,
        railHudOverlap: overlaps(rail, hud),
        railScaleOverlap: overlaps(rail, scale),
        railZoomOverlap: overlaps(rail, zoom),
        hudScaleOverlap: overlaps(hud, scale),
        searchRegionOverlap: overlaps(search, regionBtn),
        terrain3dZoomOverlap: overlaps(terrain3dBtn, zoom),
        terrain3dSearchOverlap: overlaps(terrain3dBtn, search),
      };
    })()`);
    assert.ok(mobileAudit.mapHeight >= 700, `Expected full-height map on narrow cabin viewport, got ${mobileAudit.mapHeight}`);
    assert.ok(mobileAudit.scrollWidth <= 390, `Expected zero horizontal overflow on 390px mobile map, got ${mobileAudit.scrollWidth}`);
    assert.equal(mobileAudit.railHudOverlap, false, "Mobile bottom Rail must not overlap FieldHud");
    assert.equal(mobileAudit.railScaleOverlap, false, "Mobile bottom Rail must not overlap scale bar");
    assert.equal(mobileAudit.railZoomOverlap, false, "Mobile bottom Rail must not overlap zoom controls");
    assert.equal(mobileAudit.hudScaleOverlap, false, "Mobile FieldHud must not overlap scale bar");
    assert.equal(mobileAudit.searchRegionOverlap, false, "Mobile Search must not overlap Region control");
    assert.equal(mobileAudit.terrain3dZoomOverlap, false, "Mobile 3D toggle must not overlap zoom controls");
    assert.equal(mobileAudit.terrain3dSearchOverlap, false, "Mobile 3D toggle must not overlap Search");

    // Verify 3D terrain toggle tilts camera and persists localStorage cleanly with 0 external requests.
    assert.equal(await evaluate('document.querySelector("#terrain-3d-toggle")?.getAttribute("aria-pressed")'), "false");
    await evaluate('document.querySelector("#terrain-3d-toggle").click()');
    await until('window.testMap.getPitch() >= 44');
    assert.equal(await evaluate('document.querySelector("#terrain-3d-toggle")?.getAttribute("aria-pressed")'), "true");
    assert.equal(await evaluate('localStorage.getItem("talus-terrain-3d")'), "true");
    await evaluate('document.querySelector("#terrain-3d-toggle").click()');
    await until('window.testMap.getPitch() < 1');
    assert.equal(await evaluate('document.querySelector("#terrain-3d-toggle")?.getAttribute("aria-pressed")'), "false");
    assert.equal(await evaluate('localStorage.getItem("talus-terrain-3d")'), "false");
    await evaluate('document.querySelector("#layers-toggle").click()');
    await until('document.querySelector("#layers-panel")?.dataset?.liquidSheet === "vaul"');
    assert.equal(await evaluate('Boolean(document.querySelector("#layers-panel .liquid-sheet-grabber"))'), true);
    assert.equal(await evaluate('document.querySelectorAll(\'#layers-panel [data-liquid-switch="true"]\').length >= 3'), true);
    await evaluate('document.querySelector(\'#layers-panel [aria-label="Close layers"]\').click()');

    await evaluate('document.querySelector(\'#theme-toggle [data-value="day"]\').click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), "day");

    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    for (const url of createdCleanupURLs) {
      await fetch(url, { method: "DELETE" }).catch(() => {});
    }
    await closeTab();
  }
}, 60000);

test.skipIf(!fieldBase || !debuggerURL)("exercise agency cartography, MVUM styling, Pack Slicer, Jellyfin Library & Catalog grid, overland_4x4 sparkline, and GPS track recording", async () => {
  if (!fieldBase || !debuggerURL) return;
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: fieldBase });
    await until('document.querySelector("#credit")?.hidden === false');
    await captureTestMap(evaluate, until);

    const glyphStyleURL = await evaluate<string>('window.testMap.getStyle().glyphs || ""');
    assert.ok(glyphStyleURL.includes("{fontstack}") && glyphStyleURL.includes("{range}"), `glyphs URL must preserve literal template braces: ${glyphStyleURL}`);
    assert.ok(!glyphStyleURL.includes("%7B") && !glyphStyleURL.includes("%7D"), `glyphs URL must not percent-encode template braces: ${glyphStyleURL}`);

    // 1. Verify agency-colored public lands legend + MVUM yearlong/seasonal layer styling + map-corner Map key.
    const cartographyState = await evaluate<{
      swatches: Array<string | undefined>;
      mvumKeys: Array<string | undefined>;
      hasMapKeyButton: boolean;
      hasAgencyExpression: boolean;
      hasSeasonalDash: boolean;
      hasMVUMCasing: boolean;
    }>(`(() => {
      const swatches = Array.from(document.querySelectorAll("#cartography-legend [data-agency]")).map(el => el.dataset.agency);
      const mvumKeys = Array.from(document.querySelectorAll("#cartography-legend [data-mvum]")).map(el => el.dataset.mvum);
      const styleLayers = window.testMap.getStyle().layers;
      const landFill = styleLayers.find(l => l.type === "fill" && l.id.startsWith("overlay-"));
      const mvumSeasonal = styleLayers.find(l => l.type === "line" && l.id.endsWith("-seasonal"));
      const mvumCasing = styleLayers.find(l => l.type === "line" && l.id.endsWith("-casing") && l.id.startsWith("overlay-"));
      return {
        swatches,
        mvumKeys,
        hasMapKeyButton: Boolean(document.querySelector("#access-legend")),
        hasAgencyExpression: Array.isArray(landFill?.paint?.["fill-color"]) && landFill.paint["fill-color"][0] === "case",
        hasSeasonalDash: Array.isArray(mvumSeasonal?.paint?.["line-dasharray"]),
        hasMVUMCasing: Boolean(mvumCasing),
      };
    })()`);
    assert.deepEqual(cartographyState.swatches, ["blm", "usfs", "nps", "state", "private"]);
    assert.deepEqual(cartographyState.mvumKeys, ["yearlong", "seasonal"]);
    assert.equal(cartographyState.hasMapKeyButton, true);
    assert.equal(cartographyState.hasAgencyExpression, true);
    assert.equal(cartographyState.hasSeasonalDash, true);
    assert.equal(cartographyState.hasMVUMCasing, true);

    // Mock overland_4x4 route response with elevationProfile when local Valhalla is unconfigured.
    await evaluate(`(() => {
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        const path = new URL(url, location.origin).pathname;
        const method = (init.method || "GET").toUpperCase();
        if (path === "/api/route" && method === "POST") {
          const reqBody = JSON.parse(init.body);
          if (reqBody.costing === "overland_4x4") {
            return new Response(JSON.stringify({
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
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
        }
        return origFetch(input, init);
      };
    })()`);

    // 2. Exercise full-width Jellyfin-style Library & Region Catalog grid + truncating CopyChip + Map BBox Preview.
    await evaluate('document.querySelector(\'[data-view="library"]\').click()');
    await until('document.querySelectorAll("#catalog-list .catalog-card").length >= 3');
    const libraryAudit = await evaluate<{
      archiveCards: number;
      catalogCards: number;
      statewideStatus: string;
      overflowingView: boolean;
      overflowingChips: boolean;
    }>(`(() => {
      const view = document.querySelector("#view-library");
      const chips = Array.from(document.querySelectorAll("#catalog-list .recipe-chip"));
      return {
        archiveCards: document.querySelectorAll("#archive-grid li").length,
        catalogCards: document.querySelectorAll("#catalog-list .catalog-card").length,
        statewideStatus: document.querySelector('[data-region-id="colorado-statewide"]')?.textContent,
        overflowingView: view.scrollWidth > view.clientWidth + 1,
        overflowingChips: chips.some(chip => chip.scrollWidth > chip.clientWidth + 1),
      };
    })()`);
    assert.ok(libraryAudit.archiveCards >= 3);
    assert.ok(libraryAudit.catalogCards >= 5);
    assert.match(libraryAudit.statewideStatus, /Partial coverage/);
    assert.equal(libraryAudit.overflowingView, false, "Library view must have zero horizontal scrollbar");
    assert.equal(libraryAudit.overflowingChips, false, "Recipe CopyChips must truncate without horizontal overflow");

    await evaluate('document.querySelector("#catalog-list .catalog-preview-btn").click()');
    await until('Boolean(document.querySelector("#preview-banner"))');
    const previewPolys = await evaluate('window.testMap.getSource("field-preview").getData().then(d => d.features.length)');
    assert.equal(previewPolys, 1);

    // 3. Open Trips & packs and slice current Leadville viewport into a named pack.
    await evaluate('void window.testMap.jumpTo({ center: [-106.32, 39.24], zoom: 12.5 })');
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
    await until('Boolean(document.querySelector("#pack-slice-form"))');
    await evaluate('document.querySelector(\'#slice-mode [data-value="viewport"]\').click()');
    await evaluate(`(() => {
      document.querySelector("#slice-name").value = "Halfmoon Weekend Slice";
      document.querySelector("#pack-slice-form").requestSubmit();
    })()`);
    await until('Array.from(document.querySelectorAll("#sliced-pack-list .pack-item strong")).some(el => el.textContent === "Halfmoon Weekend Slice")');

    // 4. Exercise overland_4x4 routing + inline SVG elevation profile sparkline.
    await evaluate('document.querySelector(\'[data-view="map"]\').click()');
    await evaluate(`(() => {
      const picker = document.querySelector("#search-pack");
      picker.value = picker.options[1].value;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      const fetchBeforeSearch = window.fetch;
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname === "/api/search") window.testSearchPack = url.searchParams.get("pack");
        return fetchBeforeSearch(input, init);
      };
    })()`);
    await evaluate(`(() => {
      document.querySelector("#search-input").value = "Halfmoon";
      document.querySelector("#search-form").requestSubmit();
    })()`);
    await until('document.querySelector("#search-status")?.textContent.includes("Halfmoon")');
    assert.equal(await evaluate('window.testSearchPack === document.querySelector("#search-pack").value'), true);
    await evaluate('document.querySelector("#search-clear").click()');
    await evaluate('document.querySelector("#route-toggle").click()');
    await until('Boolean(document.querySelector("#route-form"))');
    await evaluate('document.querySelector(\'#route-costing [data-value="overland_4x4"]\').click()');
    await evaluate(`(() => {
      document.querySelector("#route-start").value = "-106.2925, 39.2508";
      document.querySelector("#route-end").value = "-106.1850, 39.2815";
      document.querySelector("#route-form").requestSubmit();
    })()`);
    await until('document.querySelector("#route-elevation")?.hidden === false');
    const sparklineCheck = await evaluate<{
      paths: number;
      stats: string;
      exportedBefore: number;
    }>(`({
      paths: document.querySelectorAll("#route-elevation-svg path").length,
      stats: document.querySelector("#route-elevation-stats").textContent,
      exportedBefore: Number(document.querySelector("#route-export-gpx")?.dataset.exportedBytes || "0"),
    })`);
    assert.equal(sparklineCheck.paths, 2);
    assert.match(sparklineCheck.stats, /\+924 m/);
    assert.equal(sparklineCheck.exportedBefore, 0);

    // Verify Route GPX 1.1 client-side export, Swap Start/End, and mi/km Scale Bar & Units toggle.
    await evaluate('document.querySelector("#route-export-gpx").click()');
    const exportedBytes = await evaluate<number>('Number(document.querySelector("#route-export-gpx").dataset.exportedBytes)');
    assert.ok(exportedBytes > 250, `Expected exported GPX 1.1 payload > 250 bytes, got ${exportedBytes}`);

    await evaluate('document.querySelector("#route-swap").click()');
    assert.equal(await evaluate('document.querySelector("#route-start").value'), "-106.1850, 39.2815");
    assert.equal(await evaluate('document.querySelector("#route-end").value'), "-106.2925, 39.2508");

    assert.match(await evaluate<string>('document.querySelector(".maplibregl-ctrl-scale")?.textContent ?? ""'), /mi|ft/);
    assert.match(await evaluate<string>('document.querySelector("#route-metrics").textContent'), /^9\.1 mi/);
    await evaluate('document.querySelector(\'#units-toggle [data-value="metric"]\').click()');
    assert.equal(await evaluate('localStorage.getItem("talus-units")'), "metric");
    assert.match(await evaluate<string>('document.querySelector(".maplibregl-ctrl-scale")?.textContent ?? ""'), /km|m/);
    assert.match(await evaluate<string>('document.querySelector("#route-metrics").textContent'), /^14\.6 km/);
    await evaluate('document.querySelector(\'#units-toggle [data-value="imperial"]\').click()');

    // 5. Exercise HUD Live GPS Breadcrumb Recording -> Save Recorded GPX.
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
    await until('document.querySelector("#record-track-status")?.textContent.includes("3 pts")');

    const recordedGeoms = await evaluate<string[]>('window.testMap.getSource("field-recorded").getData().then(d => d.features.map(f => f.geometry.type))');
    assert.ok(recordedGeoms.includes("LineString"));

    await evaluate('document.querySelector("#record-track-name").value = "Arkansas Valley Breadcrumb"');
    await evaluate('document.querySelector("#record-save-btn").click()');
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
    await until('document.querySelector("#gpx-status")?.textContent === "Arkansas Valley Breadcrumb.gpx"');

    // Clean up any persisted track if running against live /api/user/tracks.
    const trksResp = await fetch(`${origin}/api/user/tracks`).catch(() => null);
    if (trksResp?.ok) {
      const trksJson = (await trksResp.json()) as { tracks?: Array<{ id: string; name: string }> };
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

test.skipIf(!fieldBase || !debuggerURL)("exercise interactive BBox draw tool, clickable BLM/MVUM Feature Inspector, offline SVG QR modal, and live Catalog Acquisition UI", async () => {
  if (!fieldBase || !debuggerURL) return;
  const origin = new URL(fieldBase).origin;
  const debuggerOrigin = new URL(debuggerURL).origin;
  const { requests, call, evaluate, until, closeTab } = await openCDPTab(debuggerOrigin, 6000);

  try {
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await call("Network.enable");
    await call("Network.setCacheDisabled", { cacheDisabled: true });
    await call("Page.navigate", { url: fieldBase });
    await until('document.querySelector("#credit")?.hidden === false');
    await captureTestMap(evaluate, until);

    // 1. Interactive BBox Draw Tool on Map -> Slice Trip Pack.
    await evaluate('void window.testMap.jumpTo({ center: [-106.33, 39.25], zoom: 11.8 })');
    await until('window.testMap.areTilesLoaded()');
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
    await until('Boolean(document.querySelector("#pack-slice-form"))');
    await evaluate('document.querySelector(\'#slice-mode [data-value="bbox"]\').click()');
    assert.equal(await evaluate('document.querySelector("#map").dataset.drawingBbox'), "true");

    await evaluate(`(() => {
      const canvas = window.testMap.getCanvas();
      const rect = canvas.getBoundingClientRect();
      const x1 = rect.left + 580;
      const y1 = rect.top + 280;
      const x2 = rect.left + 900;
      const y2 = rect.top + 540;
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: x1, clientY: y1, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, clientX: x2, clientY: y2, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: x2, clientY: y2, pointerId: 1 }));
    })()`);

    await until('document.querySelector("#map").dataset.drawingBbox === "false"');
    const bboxState = await evaluate<{
      featureTypes: string[];
      areaText: string;
      bannerText: string;
    }>(`window.testMap.getSource("field-bbox").getData().then(d => ({
      featureTypes: d.features.map(f => f.geometry.type),
      areaText: document.querySelector("#slice-bbox-area")?.textContent ?? "",
      bannerText: document.querySelector("#bbox-draw-banner")?.textContent ?? "",
    }))`);
    assert.ok(bboxState.featureTypes.includes("Polygon"), "Expected drawn Polygon in field-bbox");
    assert.equal(bboxState.featureTypes.filter(t => t === "Point").length, 4, "Expected 4 corner handles in field-bbox");
    assert.match(bboxState.areaText, /km²/);
    assert.match(bboxState.bannerText, /Selected box/);

    await evaluate(`(() => {
      document.querySelector("#slice-name").value = "Drawn Mosquito Box";
      document.querySelector("#pack-slice-form").requestSubmit();
    })()`);
    await until('Array.from(document.querySelectorAll("#sliced-pack-list .pack-item strong")).some(el => el.textContent === "Drawn Mosquito Box")');

    // 2. Offline Scannable SVG QR Codes on Pack row & Rig Discovery card (shadcn/Radix Dialog focus + Escape close).
    await evaluate('document.querySelector("#sliced-pack-list .pack-qr-btn").click()');
    await until('Boolean(document.querySelector("#qr-svg"))');
    const packQR = await evaluate<{ slot: string; value: string; pathLen: number }>(`({
      slot: document.querySelector("#qr-modal")?.dataset?.slot ?? "",
      value: document.querySelector("#qr-svg").dataset.qrValue,
      pathLen: document.querySelector("#qr-svg path")?.getAttribute("d")?.length ?? 0,
    })`);
    assert.equal(packQR.slot, "dialog-content");
    assert.match(packQR.value, /\/manifest\.json$/);
    assert.ok(packQR.pathLen > 120, `Expected non-trivial SVG QR path, got length ${packQR.pathLen}`);
    await evaluate('document.querySelector(\'#qr-modal [aria-label="Close QR code"]\').click()');
    await until('!document.querySelector("#qr-modal")');

    // Verify shadcn/Radix Popover on ? Keyboard Shortcuts opens in portal and dismisses on Escape without changing views.
    await evaluate('document.querySelector("#rail-shortcuts-btn").click()');
    await until('document.querySelector("#rail-shortcuts-popover")?.dataset?.slot === "popover-content"');
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    await until('!document.querySelector("#rail-shortcuts-popover")');

    await evaluate('document.querySelector(\'[data-view="reference"]\').click()');
    await until('Boolean(document.querySelector("#discovery-qr-btn"))');
    await evaluate('document.querySelector("#discovery-qr-btn").click()');
    await until('Boolean(document.querySelector("#qr-svg"))');
    assert.match(await evaluate<string>('document.querySelector("#qr-svg").dataset.qrValue'), /^http:\/\//);
    await evaluate('document.querySelector(\'#qr-modal [aria-label="Close QR code"]\').click()');
    await until('!document.querySelector("#qr-modal")');

    // 3. Rich Clickable Map Feature Inspector (BLM / MVUM) + Save Waypoint + Route To.
    await evaluate('document.querySelector(\'[data-view="map"]\').click()');
    await evaluate('void window.testMap.jumpTo({ center: [-106.35, 39.25], zoom: 12 })');
    await until(`(() => {
      const overlayIds = window.testMap.getStyle().layers
        .map(l => l.id)
        .filter(id => id.startsWith("overlay-"));
      const pt = window.testMap.project([-106.35, 39.25]);
      return overlayIds.length > 0 && window.testMap.queryRenderedFeatures(pt, { layers: overlayIds }).length > 0;
    })()`);

    await evaluate(`(() => {
      const pt = window.testMap.project([-106.35, 39.25]);
      window.testMap.fire("click", {
        point: pt,
        lngLat: { lng: -106.35, lat: 39.25 },
        originalEvent: new MouseEvent("click"),
      });
    })()`);
    await until('Boolean(document.querySelector("#feature-card"))');
    const inspectorInfo = await evaluate<{
      kind: string;
      agency: string;
      coords: string;
      accessNote: string;
    }>(`({
      kind: document.querySelector("#feature-card").dataset.featureKind,
      agency: document.querySelector("#feature-agency-badge")?.dataset.agencyCode ?? "",
      coords: document.querySelector("#feature-coords")?.textContent ?? "",
      accessNote: document.querySelector("#feature-access-note")?.textContent ?? "",
    })`);
    assert.ok(["land", "mvum"].includes(inspectorInfo.kind), `Expected land or mvum inspection, got ${inspectorInfo.kind}`);
    assert.ok(["BLM", "USFS", "NPS", "State", "Private"].includes(inspectorInfo.agency), `Expected agency badge, got ${inspectorInfo.agency}`);
    assert.match(inspectorInfo.coords, /39\.25000° N/);
    assert.ok(inspectorInfo.accessNote.length > 15);

    await evaluate('document.querySelector("#feature-save-waypoint").click()');
    await until('document.querySelector("#feature-save-waypoint")?.textContent.includes("Saved")');
    await evaluate('document.querySelector("#feature-route-to").click()');
    await until('Boolean(document.querySelector("#route-form"))');
    assert.match(await evaluate<string>('document.querySelector("#route-end").value'), /-106\.35000, 39\.25000/);

    // Clean up waypoint created from Feature Inspector if persisted on live user store.
    const wpsResp = await fetch(`${origin}/api/user/waypoints`).catch(() => null);
    if (wpsResp?.ok) {
      const wpsJson = (await wpsResp.json()) as {
        waypoints?: Array<{ id: string; lon: number; lat: number }>;
      };
      for (const wp of wpsJson.waypoints ?? []) {
        if (Math.abs(wp.lon - (-106.35)) < 0.001 && Math.abs(wp.lat - 39.25) < 0.001) {
          await fetch(`${origin}/api/user/waypoints/${encodeURIComponent(wp.id)}`, { method: "DELETE" }).catch(() => {});
        }
      }
    }

    // 4. Live Catalog Acquisition UI (Token Popover -> Progress -> Logs -> Cancel -> Retry -> Auto-Refresh).
    await evaluate(`(() => {
      sessionStorage.removeItem("talus-operator-token");
      const jobs = new Map();
      let seq = 0;
      window.__catalogRefreshCount = 0;
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const reqUrl = typeof input === "string" ? input : input.url;
        const parsed = new URL(reqUrl, location.origin);
        const path = parsed.pathname;
        const method = (init.method || "GET").toUpperCase();
        const headers = new Headers(init.headers || {});
        const auth = headers.get("Authorization") || "";
        const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

        if (path === "/api/catalog" && method === "GET") {
          window.__catalogRefreshCount++;
          return origFetch(input, init);
        }
        if (path.startsWith("/api/operator/")) {
          if (auth !== "Bearer secret-rig-token") {
            return jsonRes({ title: "Unauthorized", detail: "Missing or invalid operator bearer token" }, 401);
          }
          const acquireMatch = path.match(/^\\/api\\/operator\\/catalog\\/([^/]+)\\/acquire$/);
          if (acquireMatch && method === "POST") {
            const id = "acq-" + (++seq);
            const job = {
              id,
              kind: "acquire",
              regionId: decodeURIComponent(acquireMatch[1]),
              status: "running",
              stage: "Downloading Protomaps basemap & 3DEP hillshade",
              progress: 45,
              cancelable: true,
              startedAt: new Date().toISOString(),
            };
            jobs.set(id, job);
            return jsonRes(job, 202);
          }
          if (path === "/api/operator/jobs" && method === "GET") {
            for (const job of jobs.values()) {
              if (job.status === "running" && job._completeOnNextPoll) {
                job.status = "completed";
                job.progress = 100;
                job.cancelable = false;
                job.stage = "Imported 6 verified archives + search.sqlite";
              }
            }
            return jsonRes({ jobs: Array.from(jobs.values()) });
          }
          const logsMatch = path.match(/^\\/api\\/operator\\/jobs\\/([^/]+)\\/logs$/);
          if (logsMatch && method === "GET") {
            const job = jobs.get(decodeURIComponent(logsMatch[1]));
            return jsonRes({
              id: job?.id ?? "unknown",
              status: job?.status ?? "running",
              stage: job?.stage ?? "",
              progress: job?.progress ?? 0,
              lines: [
                "[1/6] Cropping Protomaps OSM basemap for moab-se-utah (-109.95,38.30,-109.15,38.90)",
                "[2/6] Fetching BLM Utah & SITLA surface management polygons",
                "[3/6] Generating 20 m USGS 3DEP vector contours",
              ],
              truncated: false,
            });
          }
          const cancelMatch = path.match(/^\\/api\\/operator\\/jobs\\/([^/]+)\\/cancel$/);
          if (cancelMatch && method === "POST") {
            const job = jobs.get(decodeURIComponent(cancelMatch[1]));
            job.status = "canceled";
            job.cancelable = false;
            job.stage = "Canceled by operator";
            return jsonRes(job, 200);
          }
          const retryMatch = path.match(/^\\/api\\/operator\\/jobs\\/([^/]+)\\/retry$/);
          if (retryMatch && method === "POST") {
            const prev = jobs.get(decodeURIComponent(retryMatch[1]));
            const id = "acq-" + (++seq);
            const next = {
              id,
              kind: "acquire",
              regionId: prev.regionId,
              status: "running",
              stage: "Resuming Moab regional build",
              progress: 72,
              cancelable: true,
              startedAt: new Date().toISOString(),
              _completeOnNextPoll: true,
            };
            jobs.set(id, next);
            return jsonRes(next, 202);
          }
          if (path.startsWith("/api/operator/library/") && method === "DELETE") {
            return jsonRes({ deleted: path.split("/").pop(), freedBytes: 1_250_000 }, 200);
          }
          if (path.startsWith("/api/operator/packs/") && method === "DELETE") {
            return jsonRes({ deleted: decodeURIComponent(path.split("/").pop()), freedBytes: 840_000 }, 200);
          }
        }
        return origFetch(input, init);
      };
    })()`);

    await evaluate('document.querySelector(\'[data-view="library"]\').click()');
    await until('Boolean(document.querySelector(\'[data-acquire-region="moab-se-utah"]\'))');

    // Clicking Acquire without a token opens the Operator Token popover automatically.
    await evaluate('document.querySelector(\'[data-acquire-region="moab-se-utah"]\').click()');
    await until('Boolean(document.querySelector("#operator-token-panel"))');
    await evaluate(`(() => {
      document.querySelector("#operator-token-input").value = "secret-rig-token";
      document.querySelector("#operator-token-panel").requestSubmit();
    })()`);
    assert.equal(await evaluate('sessionStorage.getItem("talus-operator-token")'), null);
    assert.equal(await evaluate('localStorage.getItem("talus-operator-token")'), null);
    await until('(document.querySelector("#operator-token-toggle")?.textContent ?? "").includes("Token Active")');

    // Active running job renders progress bar, stage, and expandable live log tail.
    await until('document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset.jobStatus === "running"');
    assert.equal(await evaluate('document.querySelector(\'[data-region-id="moab-se-utah"] .job-progress-bar\').getAttribute("aria-valuenow")'), "45");

    await evaluate('document.querySelector(\'[data-region-id="moab-se-utah"] .job-logs-toggle\').click()');
    await until('document.querySelector(\'[data-region-id="moab-se-utah"] .job-logs-tail\')?.textContent.includes("BLM Utah & SITLA")');

    // Cancel transitions job to canceled and exposes Retry; Retry advances to completed & auto-refreshes catalog!
    await evaluate('document.querySelector(\'[data-region-id="moab-se-utah"] .job-cancel-btn\').click()');
    await until('document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset.jobStatus === "canceled"');

    const refreshesBefore = await evaluate<number>("window.__catalogRefreshCount");
    await evaluate('document.querySelector(\'[data-region-id="moab-se-utah"] .job-retry-btn\').click()');
    await until('document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\')?.dataset.jobStatus === "completed"');
    await until(`window.__catalogRefreshCount > ${refreshesBefore}`);

    // Verify inline-confirmed archive delete in LibraryView + PWA manifest/sw endpoints.
    await evaluate('document.querySelector("#archive-grid [data-delete-archive]").click()');
    await until('Boolean(document.querySelector("#archive-grid [data-confirm-delete-archive]"))');
    await evaluate('document.querySelector("#archive-grid [data-confirm-delete-archive]").click()');
    await until('(document.querySelector("#storage-delete-status")?.textContent ?? "").includes("freed")');

    const pwaProbe = await evaluate<
      [
        { status: number; type: string; body: { display: string } },
        { status: number; type: string; len: number },
      ]
    >(`Promise.all([
      fetch("/manifest.webmanifest").then(async r => ({ status: r.status, type: r.headers.get("content-type"), body: await r.json() })),
      fetch("/sw.js").then(async r => ({ status: r.status, type: r.headers.get("content-type"), len: (await r.text()).length })),
    ])`);
    assert.equal(pwaProbe[0].status, 200);
    assert.match(pwaProbe[0].type, /manifest\+json/);
    assert.equal(pwaProbe[0].body.display, "standalone");
    assert.equal(pwaProbe[1].status, 200);
    assert.ok(pwaProbe[1].len > 200);

    // Verify inline-confirmed saved pack delete on non-default pack in Trips & Packs.
    await evaluate('document.querySelector(\'[data-view="trips"]\').click()');
    await until('Boolean(document.querySelector("#sliced-pack-list [data-delete-pack]"))');
    await evaluate('document.querySelector("#sliced-pack-list [data-delete-pack]").click()');
    await until('Boolean(document.querySelector("#sliced-pack-list [data-confirm-delete-pack]"))');
    await evaluate('document.querySelector("#sliced-pack-list [data-confirm-delete-pack]").click()');
    await until('(document.querySelector("#pack-delete-status")?.textContent ?? "").includes("freed")');

    // 5. Verify Region Quick-Jump pill, In-view Layers filter, Units persistence, and Keyboard Shortcuts (/, L, D, 3, Esc).
    await evaluate('document.querySelector(\'[data-view="map"]\').click()');
    assert.equal(await evaluate('Boolean(document.querySelector("#region-switcher .region-jump-btn"))'), true);

    // Jump completely outside Colorado -> verify In-view (0) fallback, then Western CO partial filter, then Region Quick-Jump fly-back.
    await evaluate('void window.testMap.jumpTo({ center: [-112.0, 40.5], zoom: 10 })');
    await until('document.querySelector("#coverage-banner").hidden === false');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }))');
    assert.equal(await evaluate('document.querySelector("#layers-panel").hidden'), false);
    assert.match(await evaluate<string>('document.querySelector("#layers-scope-filter").textContent'), /In view \(0\)/);
    // West of Leadville the basemap still reaches into view, but how many other layers do depends on the mounted
    // library (statewide pilot overlays or small synthetic ones), so take the expected count from the server.
    await evaluate('void window.testMap.jumpTo({ center: [-107.0, 39.25], zoom: 10 })');
    const layersInView = await evaluate<{ count: number; total: number }>(`fetch("/api/library").then(r => r.json()).then(({ entries }) => {
      const view = window.testMap.getBounds();
      const visible = entries.filter(({ bounds: [w, s, e, n] }) =>
        w <= view.getEast() && e >= view.getWest() && s <= view.getNorth() && n >= view.getSouth());
      return { count: visible.length, total: entries.length };
    })`);
    assert.ok(layersInView.count > 0, "The partial view must still include the Leadville basemap");
    await until(`document.querySelector("#layers-scope-filter").textContent.includes("In view (${layersInView.count})")`);
    if (layersInView.count < layersInView.total) {
      assert.equal(
        await evaluate(`document.querySelectorAll("#layers-panel [data-layer-row], #layers-panel .archive-select").length < ${layersInView.total}`),
        true,
      );
    }
    await evaluate('document.querySelector("#region-popover-toggle").click()');
    assert.equal(await evaluate('document.querySelector("#region-popover").hidden'), false);
    await evaluate('document.querySelector("#region-switcher .region-jump-btn").click()');
    await until('document.querySelector("#coverage-banner").hidden === true');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }))');
    await until('/In view \\(5\\)/.test(document.querySelector("#layers-scope-filter").textContent)');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    assert.equal(await evaluate('document.querySelector("#layers-panel").hidden'), true);

    // Units toggle updates localStorage and MapLibre ScaleControl.
    await evaluate('document.querySelector(\'#units-toggle [data-value="metric"]\').click()');
    assert.equal(await evaluate('localStorage.getItem("talus-units")'), "metric");
    await until('/km|m\\b/.test(document.querySelector(".maplibregl-ctrl-scale")?.textContent ?? "")');
    await evaluate('document.querySelector(\'#units-toggle [data-value="imperial"]\').click()');
    assert.equal(await evaluate('localStorage.getItem("talus-units")'), "imperial");

    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }))');
    await until('document.activeElement?.id === "search-input"');
    await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    await until('document.activeElement?.id !== "search-input"');

    const themeBeforeKey = await evaluate('document.documentElement.dataset.theme');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }))');
    const themeAfterKey = await evaluate('document.documentElement.dataset.theme');
    assert.notEqual(themeAfterKey, themeBeforeKey);
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }))');

    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))');
    assert.equal(await evaluate('Boolean(document.querySelector("#view-library"))'), true);
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    assert.equal(await evaluate('Boolean(document.querySelector("#view-library"))'), false);

    assert.ok(Array.from(requests).filter(url => /^https?:/.test(url)).every(url => new URL(url).origin === origin));
  } finally {
    await closeTab();
  }
}, 60000);
