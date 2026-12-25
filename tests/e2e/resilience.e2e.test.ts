import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupHarness,
  ensureTalusBinary,
  makeWorkDir,
  REPO_ROOT,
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

interface LibraryEntry {
  id: string;
  role?: string;
  bytes: number;
  sha256: string;
}

const libraryOf = async (origin: string): Promise<LibraryEntry[]> =>
  ((await (await fetch(`${origin}/api/library`)).json()) as { entries: LibraryEntry[] }).entries;

/** A reverse proxy in front of the rig that answers 502 for paths `down` matches, as when the rig sleeps. */
function startFaultyProxy(origin: string) {
  const state = { down: (_path: string): boolean => false };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (state.down(url.pathname)) return new Response("bad gateway", { status: 502 });
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      return fetch(`${origin}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, decompress: false });
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, state, stop: () => server.stop(true) };
}

async function search(page: E2EPage, query: string): Promise<void> {
  await page.fill("#search-input", query);
  await page.submit("#search-form");
}

const healthIs = (state: string) => `document.querySelector("#health-dot")?.dataset.health === ${JSON.stringify(state)}`;

function encodePolyline6(points: [lon: number, lat: number][]): string {
  let out = "";
  let previous = [0, 0];
  for (const [lon, lat] of points) {
    const next = [Math.round(lat * 1e6), Math.round(lon * 1e6)];
    next.forEach((value, axis) => {
      const delta = value - previous[axis]!;
      let bits = delta < 0 ? ~(delta << 1) : delta << 1;
      while (bits >= 0x20) {
        out += String.fromCharCode((0x20 | (bits & 0x1f)) + 63);
        bits >>= 5;
      }
      out += String.fromCharCode(bits + 63);
    });
    previous = next;
  }
  return out;
}

describe("Resilience: dropouts, restarts and failing engines", () => {
  test(
    "an open map notices a crash, says so, and works again after a restart without a reload",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await search(page, "Zzyzx");
        await page.until(
          'document.querySelector("#search-status")?.dataset.error === "false" && /No offline matches/.test(document.querySelector("#search-status").textContent)',
          "a search without hits is not an error",
        );

        await server.crash();
        await search(page, "Leadville");
        await page.until(
          'document.querySelector("#search-status")?.dataset.error === "true" && /Can’t reach the Talus appliance/.test(document.querySelector("#search-status").textContent)',
          "search explains that the rig is gone",
        );
        await page.until(healthIs("error"), "health dot turns red with nobody asking", 45000);

        await server.restart();
        await page.until(`!(${healthIs("error")})`, "health dot recovers", 30000);
        await search(page, "Leadville");
        await page.until('document.querySelectorAll("#search-results .search-hit").length > 0', "search works again");
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
        await server.stop();
      }
    },
    180000,
  );

  test(
    "one visit is enough to reload offline and open every view",
    async () => {
      const server = await startTalusServer();
      const page = await browser.openPage();
      try {
        await page.goto(server.baseURL);
        await page.until(
          "navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller))",
          "service worker controls the page",
          30000,
        );
        const cached = await page.evaluate<string[]>(`(async () => {
          const shell = (await caches.keys()).find(name => name.startsWith("talus-shell-"));
          return (await (await caches.open(shell)).keys()).map(request => new URL(request.url).pathname);
        })()`);
        for (const chunk of readdirSync(join(REPO_ROOT, "ui", "chunks"))) {
          assert.ok(cached.includes(`/chunks/${chunk}`), `${chunk} was not precached: ${cached}`);
        }

        await server.crash();
        await page.reload({ soft: true });
        for (const view of ["library", "reference"]) {
          await page.until(`Boolean(document.querySelector('[data-view="${view}"]'))`, "app rendered offline");
          await page.click(`[data-view="${view}"]`);
          await page.until(`Boolean(document.querySelector("#view-${view}"))`, `${view} view opened offline`);
        }

        await server.restart();
        await page.click('[data-view="map"]');
        await page.waitForMapReady({ timeoutMs: 60000 });
      } finally {
        await page.close();
        await server.stop();
      }
    },
    180000,
  );

  test(
    "layers that failed while the map was loading come back when the rig does",
    async () => {
      const server = await startTalusServer();
      const proxy = startFaultyProxy(server.origin);
      const page = await browser.openPage();
      try {
        const lost = (await libraryOf(server.origin)).filter(entry => entry.role === "terrain" || entry.role === "land-management");
        assert.equal(lost.length, 2, "fixtures provide a raster and a GeoJSON layer to lose");
        proxy.state.down = path => lost.some(entry => path === `/archives/${entry.id}`);
        await page.goto(`${proxy.origin}/`);
        await page.until(
          '/Can’t reach the Talus appliance/.test(document.querySelector("#map-message")?.textContent ?? "")',
          "the map says the rig is unreachable",
          60000,
        );
        const terrain = lost.find(entry => entry.role === "terrain")!;
        const land = lost.find(entry => entry.role === "land-management")!;
        const landShown = `window.testMap.querySourceFeatures("overlay-${land.id}").length > 0`;
        assert.equal(await page.evaluate(landShown), false);

        proxy.state.down = () => false;
        await page.until(`Boolean(window.testMap.getSource("raster-${terrain.id}").tiles)`, "terrain source loaded", 60000);
        await page.until(landShown, "land ownership is drawn", 30000);
        await page.until('document.querySelector("#map-message")?.hidden === true', "the warning clears", 30000);
      } finally {
        await page.close();
        proxy.stop();
        await server.stop();
      }
    },
    180000,
  );

  test(
    "a view whose code fails to download leaves the map alone and can be retried",
    async () => {
      const server = await startTalusServer();
      const proxy = startFaultyProxy(server.origin);
      const page = await browser.openPage();
      try {
        // Without a service worker, as over plain HTTP on the LAN.
        await page.call("Network.setBypassServiceWorker", { bypass: true });
        proxy.state.down = path => path.startsWith("/chunks/LibraryView");
        await page.goto(`${proxy.origin}/`);
        await page.waitForMapReady();
        await page.click('[data-view="library"]');
        await page.until('Boolean(document.querySelector("#view-load-error"))', "load failure explained");
        assert.equal(await page.evaluate('Boolean(document.querySelector("#map canvas"))'), true, "the map must stay mounted");

        proxy.state.down = () => false;
        await page.evaluate('document.querySelector("#view-load-error button").click()');
        await page.until('Boolean(document.querySelector("#view-library"))', "library opened on the second try");
      } finally {
        await page.close();
        proxy.stop();
        await server.stop();
      }
    },
    120000,
  );

  test(
    "routing shows climb per leg, explains failures, and recovers",
    async () => {
      let mode: "ok" | "broken" | "hung" = "ok";
      const valhalla = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 60,
        async fetch(req) {
          const { pathname } = new URL(req.url);
          if (pathname === "/status") return Response.json({ version: "3.5.1" });
          if (mode === "broken") return Response.json({ error: "boom" }, { status: 500 });
          if (mode === "hung") await Bun.sleep(30000);
          // As Valhalla does, distances are kilometers in a route and meters in a height profile.
          if (pathname === "/height") return Response.json({ range_height: [[0, 3000], [9000, 3500], [18400, 3200]] });
          const leg = (points: [number, number][], length: number) => ({
            summary: { length, time: 600 },
            shape: encodePolyline6(points),
            maneuvers: [{ instruction: "Drive.", length, time: 600 }],
          });
          return Response.json({
            trip: {
              summary: { length: 18.4, time: 1200 },
              legs: [leg([[-106.2925, 39.2508], [-106.34, 39.21]], 9), leg([[-106.34, 39.21], [-106.425, 39.1605]], 9.4)],
            },
          });
        },
      });
      const server = await startTalusServer({ routingURL: `http://127.0.0.1:${valhalla.port}` });
      const page = await browser.openPage();
      const failsWith = (pattern: RegExp) =>
        page.until(
          `document.querySelector("#route-status")?.dataset.error === "true" && ${pattern}.test(document.querySelector("#route-status").textContent)`,
          `route error ${pattern}`,
          25000,
        );
      try {
        const answer = await fetch(`${server.origin}/api/route`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            costing: "auto",
            waypoints: [
              { longitude: -106.2925, latitude: 39.2508 },
              { longitude: -106.34, latitude: 39.21 },
              { longitude: -106.425, latitude: 39.1605 },
            ],
          }),
        });
        const route = (await answer.json()) as {
          legs: { ascentMeters: number; descentMeters: number }[];
          elevationProfile: { distanceKm: number }[];
        };
        assert.deepEqual(route.legs.map(leg => [leg.ascentMeters, leg.descentMeters]), [[500, 0], [0, 300]]);
        assert.equal(route.elevationProfile.at(-1)?.distanceKm, 18.4);

        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click("#route-toggle");
        await page.until('Boolean(document.querySelector("#route-form"))', "directions form");
        await page.fill("#route-start", "-106.2925, 39.2508");
        await page.fill("#route-end", "-106.4250, 39.1605");

        mode = "broken";
        await page.submit("#route-form");
        await failsWith(/routing engine failed: boom/);
        mode = "hung";
        await page.submit("#route-form");
        await failsWith(/timed out/);
        mode = "ok";
        await page.until('document.querySelector("#route-submit")?.disabled === false', "planner is usable again");
        await page.submit("#route-form");
        await page.until('/^11\\.4 mi/.test(document.querySelector("#route-metrics")?.textContent ?? "")', "route computed");
        assert.match(await page.evaluate<string>('document.querySelector("#route-status").textContent'), /^$/);
      } finally {
        await page.close();
        await server.stop();
        valhalla.stop(true);
      }
    },
    120000,
  );

  test(
    "a pack download cut off mid-file resumes where it stopped",
    async () => {
      const server = await startTalusServer();
      const scratch = makeWorkDir("cutoff-");
      const cutAt = 1000;
      const ranges: (string | null)[] = [];
      const flaky = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const { pathname } = new URL(req.url);
          const upstream = await fetch(`${server.origin}${pathname}`, { headers: req.headers, decompress: false });
          if (!pathname.endsWith("/map.pmtiles")) return upstream;
          ranges.push(req.headers.get("range"));
          if (ranges.length > 1) return upstream;
          const bytes = new Uint8Array(await upstream.arrayBuffer());
          let sent = false;
          const body = new ReadableStream({
            async pull(controller) {
              if (sent) {
                await Bun.sleep(300);
                controller.error(new Error("connection lost"));
                return;
              }
              sent = true;
              controller.enqueue(bytes.slice(0, cutAt));
            },
          });
          return new Response(body, { status: upstream.status, headers: upstream.headers });
        },
      });
      try {
        const out = join(scratch, "pack");
        const manifestURL = `http://127.0.0.1:${flaky.port}/trip-pack/manifest.json`;
        const fetchPack = async () => {
          const proc = Bun.spawn([server.talusBin, "pack", "fetch", "-out", out, manifestURL], { stdout: "ignore", stderr: "ignore" });
          return proc.exited;
        };
        assert.notEqual(await fetchPack(), 0, "a cut-off download must fail");
        assert.equal(existsSync(out), false, "a partial pack must not look finished");
        assert.equal(statSync(join(`${out}.partial`, "map.pmtiles")).size, cutAt);

        assert.equal(await fetchPack(), 0);
        assert.deepEqual(ranges, [null, `bytes=${cutAt}-`]);
        runCommandChecked([server.talusBin, "pack", "verify", out]);
      } finally {
        flaky.stop(true);
        await server.stop();
        rmWorkDir(scratch);
      }
    },
    60000,
  );

  test(
    "archives honor byte ranges exactly, before and after a restart",
    async () => {
      const server = await startTalusServer();
      try {
        const basemap = (await libraryOf(server.origin)).find(entry => entry.role === "basemap")!;
        const disk = readFileSync(join(server.libraryDir, basemap.id, "archive.pmtiles"));
        const url = `${server.origin}/archives/${basemap.id}`;
        const size = disk.length;
        const check = async () => {
          for (const [range, from, to] of [
            ["bytes=0-126", 0, 127],
            ["bytes=500-999", 500, 1000],
            [`bytes=${size - 10}-${size + 5000}`, size - 10, size],
            ["bytes=-64", size - 64, size],
          ] as const) {
            const res = await fetch(url, { headers: { Range: range } });
            assert.equal(res.status, 206, range);
            assert.equal(res.headers.get("content-range"), `bytes ${from}-${to - 1}/${size}`);
            assert.equal(res.headers.get("etag"), `"${basemap.sha256}"`);
            assert.ok(disk.subarray(from, to).equals(Buffer.from(await res.arrayBuffer())), `${range} returned other bytes`);
          }
          const whole = await fetch(url);
          assert.equal(whole.status, 200);
          assert.equal((await whole.arrayBuffer()).byteLength, size);
          const beyond = await fetch(url, { headers: { Range: `bytes=${size}-` } });
          assert.equal(beyond.status, 416);
          assert.doesNotMatch(beyond.headers.get("cache-control") ?? "", /immutable/, "an error must not be cached for a year");
        };
        await check();
        await server.crash();
        await server.restart();
        await check();
      } finally {
        await server.stop();
      }
    },
    60000,
  );
});
