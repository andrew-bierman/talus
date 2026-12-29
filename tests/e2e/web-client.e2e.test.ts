import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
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
  type TalusServerInstance,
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

// Records every delete the page sends, holds each long enough to be pressed again, and can refuse them.
const WATCH_DELETES = `(() => {
  const real = window.fetch;
  window.deletes = [];
  window.refuseDeletes = false;
  window.fetch = async (input, init) => {
    if (init?.method !== "DELETE") return real(input, init);
    window.deletes.push(String(input));
    await new Promise(done => setTimeout(done, 300));
    await window.holdDeletes;
    if (window.refuseDeletes) return Response.json({ detail: "The disk is read-only." }, { status: 500 });
    return real(input, init);
  };
})()`;

const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  "Shift+Tab": { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
};

async function press(page: E2EPage, name: keyof typeof KEYS): Promise<void> {
  await page.call("Input.dispatchKeyEvent", { type: "keyDown", ...KEYS[name] });
  await page.call("Input.dispatchKeyEvent", { type: "keyUp", ...KEYS[name] });
}

async function postJSON(origin: string, path: string, body: unknown): Promise<void> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.ok, true, `${path}: ${response.status}`);
}

interface DeleteCase {
  kind: string;
  view: string;
  heading: string;
  status: string;
  /** The form that asks for the operator token, for deletes that need one. */
  tokenInput?: string;
  add(server: TalusServerInstance, name: string): Promise<void>;
}

const DELETE_CASES: DeleteCase[] = [
  {
    kind: "waypoint",
    view: "trips",
    heading: "Waypoints",
    status: "#waypoint-status",
    add: (server, name) => postJSON(server.origin, "/api/user/waypoints", { name, lat: 39.2, lon: -106.3, notes: "" }),
  },
  {
    kind: "track",
    view: "trips",
    heading: "GPX",
    status: "#track-store-status",
    add: (server, name) => postJSON(server.origin, "/api/user/tracks", { name, gpx: LEADVILLE_GPX }),
  },
  {
    kind: "pack",
    view: "trips",
    heading: "Saved Packs",
    status: "#pack-delete-status",
    tokenInput: "#trips-operator-token-input",
    async add(server, name) {
      mkdirSync(join(server.stateDir, "packs"), { recursive: true });
      cpSync(server.packDir, join(server.stateDir, "packs", name.toLowerCase().replaceAll(" ", "-")), { recursive: true });
    },
  },
  {
    kind: "archive",
    view: "library",
    heading: "Installed on Rig",
    status: "#storage-delete-status",
    tokenInput: "#operator-token-input",
    // The library already holds the archives of one region.
    add: async () => {},
  },
  {
    kind: "advisory",
    view: "reference",
    heading: "Field Advisories",
    status: "#advisory-form-status",
    add: (server, name) =>
      postJSON(server.origin, "/api/user/advisories", { title: name, source: "Ranger", body: "Gate closed.", expiresAt: "2099-01-01T00:00:00Z" }),
  },
  {
    kind: "document",
    view: "reference",
    heading: "Offline Manuals",
    status: "#document-form-status",
    async add(server, name) {
      const form = new FormData();
      form.append("file", new File([`# ${name}`], `${name}.md`, { type: "text/markdown" }));
      form.append("title", name);
      const response = await fetch(`${server.origin}/api/user/documents`, { method: "POST", body: form });
      assert.equal(response.ok, true, `document: ${response.status}`);
    },
  },
];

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

  test(
    "pins added, edited or deleted on another device are kept in step",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      const post = async (name: string) =>
        (await (
          await fetch(`${server.origin}/api/user/waypoints`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, lat: 39.2, lon: -106.3, notes: "" }),
          })
        ).json()) as { id: string };
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        const camp = await post("Camp from another phone");
        await page.click('[data-view="trips"]');
        await page.until(`/Camp from another phone/.test(${text("#waypoint-list")})`, "opening Trips shows the new pin", 8000);

        // Both devices edit the pin, each a different field.
        await page.click(".waypoint-edit");
        await page.click('.waypoint-inline-editor [data-waypoint-category="camp"]');
        await fetch(`${server.origin}/api/user/waypoints/${camp.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notes: "Spring is dry" }),
        });
        await page.click(".waypoint-edit-save");
        await page.until('!document.querySelector(".waypoint-inline-editor")', "edit saved");
        const [edited] = await listOf<{ notes: string; category: string }>(server.origin, "waypoints");
        assert.deepEqual([edited?.notes, edited?.category], ["Spring is dry", "camp"], "the other device's note survives");

        await fetch(`${server.origin}/api/user/waypoints/${camp.id}`, { method: "DELETE" });
        await page.click("[data-delete-waypoint]");
        await page.click("[data-confirm-delete-waypoint]");
        await page.until('!document.querySelector(".waypoint-item")', "a pin that is already gone leaves the list", 8000);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "a region that finishes downloading while the map is open can be searched",
    async () => {
      const workDir = makeWorkDir("late-acquire-");
      const stub = createDeterministicAcquireStub(workDir, ensureTalusBinary());
      writeFileSync(stub.modeFile, "complete");
      const release = join(workDir, "release");
      const script = join(workDir, "slow-acquire.sh");
      writeFileSync(script, `#!/usr/bin/env bash\nwhile [ ! -f '${release}' ]; do sleep 0.2; done\nexec '${stub.scriptPath}' "$@"\n`);
      chmodSync(script, 0o755);
      const server = await startTalusServer({ operatorToken: "web-client-token", acquireScript: script });
      const page = await browser.openPage();
      try {
        // The job list asked for just before the download starts arrives after it.
        await beforeLoad(page, `(() => {
          const real = window.fetch;
          let held = false;
          window.fetch = async (...args) => {
            const response = await real(...args);
            if (!held && String(args[0]) === "/api/operator/jobs") { held = true; await response.clone().text(); await new Promise(done => setTimeout(done, 1500)); }
            return response;
          };
        })()`);
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('[data-view="library"]');
        await page.click('[data-acquire-region="moab-se-utah"]');
        await page.until('Boolean(document.querySelector("#operator-token-panel"))', "token prompt");
        await page.fill("#operator-token-input", server.operatorToken);
        await page.submit("#operator-token-panel");
        await Bun.sleep(3000);
        const job = 'Boolean(document.querySelector(\'[data-region-id="moab-se-utah"] .region-job-box\'))';
        assert.equal(await page.evaluate(job), true, "the running download stays visible");

        await page.click('[data-view="map"]');
        writeFileSync(release, "");
        const packs = 'Array.from(document.querySelectorAll("#search-pack option")).some(option => /moab/i.test(option.textContent))';
        await page.until('Boolean(document.querySelector("#region-switcher")) && /Moab/.test(document.querySelector("#region-switcher").textContent)', "region offered", 60000);
        await page.until(packs, "its place index is offered too", 10000);
      } finally {
        await page.close();
        await server.stop();
        rmWorkDir(workDir);
      }
    },
    180000,
  );

  test(
    "a layer installed while the map is open is drawn without moving the map",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      const workDir = makeWorkDir("late-layer-");
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.evaluate("void window.testMap.jumpTo({ center: [-106.31, 39.21], zoom: 12.5 })");
        const file = join(workDir, "land.geojson");
        const ring = [[-106.4, 39.1], [-106.2, 39.1], [-106.2, 39.3], [-106.4, 39.3], [-106.4, 39.1]];
        writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } }] }));
        const imported = runCommandChecked([
          server.talusBin, "import", "-library", server.libraryDir, "-title", "Late land status", "-role", "land-management",
          "-source", "https://example.invalid/", "-attribution", "Test", "-license", "CC0-1.0", file,
        ]);
        const id = imported.stdout.trim().split(/\s+/)[0];
        await page.until(`Boolean(window.testMap.getSource("overlay-${id}"))`, "new layer mounted", 45000);
        const view = await page.evaluate<number[]>("[window.testMap.getCenter().lng, window.testMap.getCenter().lat, window.testMap.getZoom()]");
        [-106.31, 39.21, 12.5].forEach((value, i) => assert.ok(Math.abs(view[i]! - value) < 0.001, `map moved to ${view}`));
      } finally {
        await page.close();
        await server.stop();
        rmWorkDir(workDir);
      }
    },
    120000,
  );

  test(
    "a route that fails says the line on the map is the previous one",
    async () => {
      let found = true;
      const valhalla = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const { pathname } = new URL(req.url);
          if (pathname === "/status") return Response.json({ version: "3.5.1" });
          if (pathname === "/height") return Response.json({ range_height: [] });
          if (!found) return Response.json({ error_code: 442, error: "No path could be found for input" }, { status: 400 });
          const summary = { length: 1.4, time: 120 };
          // Polyline6 of 39.25,-106.29 to 39.26,-106.3.
          return Response.json({ trip: { summary, legs: [{ summary, shape: "_yfejA~`ytiE_pR~oR", maneuvers: [{ instruction: "Drive.", ...summary }] }] } });
        },
      });
      const server = await startTalusServer({ routingURL: `http://127.0.0.1:${valhalla.port}` });
      const page = await browser.openPage();
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click("#route-toggle");
        await page.fill("#route-start", "-106.29, 39.25");
        await page.fill("#route-end", "-106.30, 39.26");
        await page.submit("#route-form");
        await page.until('Boolean(document.querySelector("#route-metrics"))', "first route");
        found = false;
        await page.fill("#route-end", "-106.10, 39.30");
        await page.submit("#route-form");
        await page.until('document.querySelector("#route-status")?.dataset.error === "true"', "second route fails");
        assert.match(await page.evaluate<string>(text("#route-status")), /previous route is still displayed/);
      } finally {
        await page.close();
        await server.stop();
        valhalla.stop(true);
      }
    },
    120000,
  );

  for (const item of DELETE_CASES) {
    test(
      `deleting a saved ${item.kind} asks once and keeps the keyboard in place`,
      async () => {
        const server = await startTalusServer({ operatorToken: "web-client-token" });
        const page = await browser.openPage();
        const ids = () =>
          page.evaluate<string[]>(`Array.from(document.querySelectorAll("[data-delete-${item.kind}]"), b => b.dataset.delete${item.kind[0]!.toUpperCase()}${item.kind.slice(1)})`);
        const row = (id: string) => `[data-delete-${item.kind}="${id}"]`;
        const onDelete = (id: string, why: string) => page.until(`Boolean(document.activeElement?.matches(${JSON.stringify(row(id))}))`, why, 8000);
        const onCancel = (why: string) => page.until('document.activeElement?.textContent === "Cancel" && Boolean(document.activeElement.closest("[data-confirming]"))', why, 8000);
        const sent = () => page.evaluate<number>("window.deletes.length");
        const confirm = async (presses = 1) => {
          await press(page, "Enter");
          await onCancel("Cancel takes focus");
          await press(page, "Shift+Tab");
          assert.equal(await page.evaluate(`Boolean(document.activeElement?.matches("[data-confirm-delete-${item.kind}]"))`), true);
          for (let i = 0; i < presses; i++) await press(page, "Enter");
        };
        try {
          for (const name of ["Alpha", "Bravo", "Charlie", "Delta"]) {
            await item.add(server, `${name} with a name that is much too long for one line on a phone`);
          }
          await beforeLoad(page, WATCH_DELETES);
          await page.setViewport({ width: 390, height: 844, mobile: true });
          await page.goto(server.baseURL);
          await page.waitForMapReady();
          await page.click(`[data-view="${item.view}"]`);
          await page.until(`document.querySelectorAll("[data-delete-${item.kind}]").length >= 3`, "rows listed", 10000);
          let [first] = await ids();
          assert.ok(first);

          await page.evaluate(`document.querySelector(${JSON.stringify(row(first))}).focus()`);
          await press(page, "Enter");
          await onCancel("Cancel takes focus");
          const spill = await page.evaluate<string[]>(`(() => {
            const group = document.querySelector("[data-confirming]");
            const row = group.closest("li").getBoundingClientRect();
            return Array.from(group.querySelectorAll("button")).filter(button => {
              const box = button.getBoundingClientRect();
              return box.width === 0 || box.left < row.left || box.right > row.right || box.right > window.innerWidth;
            }).map(button => button.textContent);
          })()`);
          assert.deepEqual(spill, [], "both buttons fit in the row on a phone");
          const nameWidth = await page.evaluate<number>('document.querySelector("[data-confirming]").closest("li").querySelector(".truncate").getBoundingClientRect().width');
          assert.ok(nameWidth >= 90, `the name of what is deleted stays readable, not ${nameWidth} px wide`);
          await press(page, "Enter");
          await onDelete(first, "Cancel returns to Delete");
          await press(page, "Enter");
          await onCancel("Cancel takes focus again");
          await press(page, "Escape");
          await onDelete(first, "Escape returns to Delete");
          assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(first))})?.offsetParent)`), true, "Escape leaves the panel open");
          assert.equal(await sent(), 0, "nothing is deleted before the confirmation");

          if (item.tokenInput) {
            const askedForToken = (why: string) => page.until(`Boolean(document.activeElement?.matches("${item.tokenInput}"))`, why, 5000);
            const submit = async (token: string, presses = 1) => {
              await page.fill(item.tokenInput!, token);
              await page.evaluate(`document.querySelector("${item.tokenInput}").focus()`);
              for (let i = 0; i < presses; i++) await press(page, "Enter");
            };
            const askAgain = async () => {
              await page.evaluate(`document.querySelector(${JSON.stringify(row(first!))}).focus()`);
              await onDelete(first!, "row takes focus before confirming");
              await confirm();
            };

            await confirm();
            await askedForToken("the token field takes focus");
            await askAgain();
            await askedForToken("the token field takes focus again");
            assert.equal(await sent(), 0, "no request without a token");

            await page.evaluate("window.refuseDeletes = true");
            await page.evaluate("void (window.holdDeletes = new Promise(done => { window.releaseDeletes = done; }))");
            await submit("wrong-token");
            await page.until("window.deletes.length === 1", "the token form sends the delete", 5000);
            if (item.kind === "pack") {
              await page.evaluate('Array.from(document.querySelectorAll("#trips-operator-token-form button")).find(button => button.textContent === "Cancel").click()');
              await Bun.sleep(100);
              assert.equal(await page.evaluate(`Boolean(document.querySelector("${item.tokenInput}"))`), true, "a delete that is already running cannot be called off");
            } else {
              await page.until('document.activeElement?.id === "operator-token-toggle"', "the library closes its form at once and hands the focus back", 5000);
            }
            await askAgain();
            await page.evaluate("window.releaseDeletes()");
            await onDelete(first, "a failed delete returns to Delete");
            assert.equal(await sent(), 1, "the row joins the delete that the form started");
            await page.until(`!document.querySelector("${item.tokenInput}")`, "no form is left that would delete this later", 5000);

            await page.evaluate("window.refuseDeletes = false");
            await confirm();
            await askedForToken("a refused token is asked for again");
            await page.evaluate("window.refuseDeletes = true");
            await submit("wrong-token");
            await onDelete(first, "a delete that fails after its token form returns to Delete");
            await page.evaluate("window.refuseDeletes = false");

            await confirm();
            await askedForToken("the token form opens again");
            await submit("wrong-token");
            await page.until("window.deletes.length === 5", "the wrong token is tried", 5000);
            await page.until('/invalid operator token/i.test(document.body.textContent)', "the refusal is explained", 5000);
            await askedForToken("the token field keeps focus after a refusal");
            assert.ok((await ids()).includes(first), "a refused token deletes nothing");

            const next = (await ids())[1]!;
            // The library's form has closed by a second press, which would open it again.
            await submit(server.operatorToken, item.kind === "pack" ? 2 : 1);
            await onDelete(next, "the next row takes focus after the token is accepted");
            assert.equal(await sent(), 6);
            first = next;
          }

          const before = await sent();
          await page.evaluate("window.refuseDeletes = true");
          await confirm();
          await page.until(`document.querySelector("${item.status}")?.dataset.error === "true"`, "the error is shown", 8000);
          assert.match(await page.evaluate<string>(text(item.status)), /disk is read-only/);
          await onDelete(first, "a failed delete returns to Delete");
          await page.evaluate("window.refuseDeletes = false");

          const next = (await ids())[1]!;
          await confirm(2);
          await onDelete(next, "the next row takes focus");
          await page.until(`!document.querySelector(${JSON.stringify(row(first))})`, "the row is gone", 8000);
          assert.equal(await sent(), before + 2, "a double press sends one request");
          assert.notEqual(await page.evaluate(`document.querySelector("${item.status}")?.dataset.error`), "true", "the old error is gone");

          const last = (await ids()).at(-1)!;
          await page.evaluate(`document.querySelector(${JSON.stringify(row(last))}).focus()`);
          await confirm();
          await page.until(
            `Boolean(document.activeElement?.matches("[data-section-heading]")) && document.activeElement.textContent.includes("${item.heading}")`,
            "the list heading takes focus after the last row",
            8000,
          );
          await page.until(`!document.querySelector(${JSON.stringify(row(last))})`, "the last row is gone", 8000);

          const [slow] = await ids();
          await page.evaluate(`document.querySelector(${JSON.stringify(row(slow!))}).focus()`);
          await page.evaluate("void (window.holdDeletes = new Promise(done => { window.releaseDeletes = done; }))");
          await confirm();
          const moved = await page.evaluate(`(() => {
            for (const button of document.querySelectorAll("button:not(li button)")) {
              if (button.closest(":has(> [data-section-heading])") || button.matches("[data-section-heading]")) continue;
              button.focus();
              if (document.activeElement === button) return Boolean(window.movedTo = button);
            }
            return false;
          })()`);
          assert.equal(moved, true, "another button takes focus");
          await page.evaluate("window.releaseDeletes()");
          await page.until(`!document.querySelector(${JSON.stringify(row(slow!))})`, "the slow delete finished", 8000);
          await Bun.sleep(300);
          assert.equal(await page.evaluate("document.activeElement === window.movedTo"), true, "focus stays where the person moved it");
        } finally {
          await page.close();
          await server.stop();
        }
      },
      120000,
    );
  }
});
