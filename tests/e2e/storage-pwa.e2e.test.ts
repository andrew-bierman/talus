import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupHarness,
  ensureTalusBinary,
  makeWorkDir,
  rmWorkDir,
  runCommandChecked,
  startHeadlessBrowser,
  startTalusServer,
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

function extractExternalHttpUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'`<>\\)]+/gi) ?? [];
  return matches.filter(raw => {
    // Permit W3C SVG/XML namespace identifiers inside inline data:image/svg+xml icons or comments.
    if (/^https?:\/\/www\.w3\.org\//i.test(raw)) return false;
    try {
      const parsed = new URL(raw);
      return parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "[::1]";
    } catch {
      return true;
    }
  });
}

describe("Installable offline PWA & operator storage reclamation E2E", () => {
  test(
    "serves offline /manifest.webmanifest and /sw.js with zero external URLs and enforces token-gated pack & archive deletion",
    async () => {
      const operatorToken = "e2e-v010-storage-operator-token";
      const server = await startTalusServer({ operatorToken });
      const scratch = makeWorkDir("storage-pwa-");
      const page = await browser.openPage({ width: 1440, height: 900 });

      try {
        // 1. Verify /manifest.webmanifest returns 200, valid standalone PWA JSON, #0b0d10 theme color, embedded icon, and 0 external URLs.
        const manifestRes = await fetch(`${server.origin}/manifest.webmanifest`);
        assert.equal(manifestRes.status, 200, "GET /manifest.webmanifest must return HTTP 200");
        const manifestRaw = await manifestRes.text();
        assert.deepEqual(
          extractExternalHttpUrls(manifestRaw),
          [],
          "manifest.webmanifest must contain zero external network URLs",
        );
        const manifest = JSON.parse(manifestRaw) as {
          name?: string;
          short_name?: string;
          display?: string;
          theme_color?: string;
          icons?: Array<{ src?: string; type?: string }>;
        };
        assert.match(String(manifest.name ?? manifest.short_name ?? ""), /talus/i);
        assert.equal(manifest.display, "standalone");
        assert.equal(String(manifest.theme_color ?? "").toLowerCase(), "#0b0d10");
        assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1, "PWA manifest must declare at least one icon");

        // 2. Verify /sw.js returns 200 JavaScript, zero external URLs, shell asset precache, and live API/tile/pack bypass.
        const swRes = await fetch(`${server.origin}/sw.js`);
        assert.equal(swRes.status, 200, "GET /sw.js must return HTTP 200");
        assert.match(swRes.headers.get("content-type") ?? "", /javascript/i);
        const swSource = await swRes.text();
        assert.ok(swSource.length > 100, "Service worker script must not be empty");
        assert.deepEqual(
          extractExternalHttpUrls(swSource),
          [],
          "Service worker /sw.js must contain zero external network URLs",
        );
        assert.match(swSource, /\/app\.js/);
        assert.match(swSource, /\/style\.css/);
        assert.match(swSource, /manifest\.webmanifest/);
        assert.match(swSource, /\/api\//);

        // 3. Stage a disposable regional pack in <state>/packs/<id> and a disposable GeoJSON overlay archive in <library>/<sha256>.
        const disposablePackID = "disposable-ridge-pack";
        const disposablePackDir = join(server.stateDir, "packs", disposablePackID);
        mkdirSync(join(server.stateDir, "packs"), { recursive: true });
        cpSync(server.packDir, disposablePackDir, { recursive: true });
        assert.equal(existsSync(disposablePackDir), true);

        const disposableOverlayPath = join(scratch, "disposable-camp-zone.geojson");
        writeFileSync(
          disposableOverlayPath,
          JSON.stringify({
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: { NAME: "Disposable Dispersed Camp Loop" },
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [-106.331, 39.231],
                    [-106.312, 39.248],
                  ],
                },
              },
            ],
          }),
        );
        const importOut = runCommandChecked([
          server.talusBin,
          "import",
          "-library",
          server.libraryDir,
          "-title",
          "Disposable Dispersed Camp Loop",
          "-role",
          "overlay",
          "-vintage",
          "2026-12-10",
          "-source",
          "https://planet.openstreetmap.org",
          "-license",
          "ODbL-1.0",
          "-attribution",
          "© OpenStreetMap contributors",
          disposableOverlayPath,
        ]);
        const disposableSha = importOut.stdout.trim().split(/\s+/)[0] ?? "";
        assert.match(disposableSha, /^[0-9a-f]{64}$/);
        const disposableArchiveDir = join(server.libraryDir, disposableSha);
        assert.equal(existsSync(disposableArchiveDir), true);

        // Confirm both appear in GET /api/packs and GET /api/library before deletion.
        const packsBefore = (await (await fetch(`${server.origin}/api/packs`)).json()) as {
          packs: Array<{ id: string }>;
        };
        assert.equal(packsBefore.packs.some(p => p.id === disposablePackID), true);

        const libBefore = (await (await fetch(`${server.origin}/api/library`)).json()) as {
          entries: Array<{ id: string }>;
        };
        assert.equal(libBefore.entries.some(e => e.id === disposableSha), true);

        // 4. Verify DELETE /api/operator/packs/{id}: 401 without token, 400 for "default", 200 with bearer token -> removed from API & disk.
        const unauthPackDel = await fetch(`${server.origin}/api/operator/packs/${disposablePackID}`, {
          method: "DELETE",
        });
        assert.equal(unauthPackDel.status, 401, "DELETE /api/operator/packs/{id} without token must return 401");
        assert.equal(existsSync(disposablePackDir), true, "Unauthenticated delete must not remove pack from disk");

        const defaultPackDel = await fetch(`${server.origin}/api/operator/packs/default`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${operatorToken}` },
        });
        assert.equal(defaultPackDel.status, 400, 'DELETE /api/operator/packs/default must be rejected with 400');

        const authPackDel = await fetch(`${server.origin}/api/operator/packs/${disposablePackID}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${operatorToken}` },
        });
        assert.equal(authPackDel.status, 200, "Authenticated DELETE /api/operator/packs/{id} must return 200");
        const packDelBody = (await authPackDel.json()) as { deleted?: boolean | string; freedBytes?: number };
        assert.ok(packDelBody.deleted, `Expected truthy deleted field, got ${JSON.stringify(packDelBody)}`);
        assert.ok(
          typeof packDelBody.freedBytes === "number" && packDelBody.freedBytes > 0,
          `Expected freedBytes > 0, got ${JSON.stringify(packDelBody)}`,
        );
        assert.equal(existsSync(disposablePackDir), false, "Deleted pack directory must be removed from disk");

        const packsAfter = (await (await fetch(`${server.origin}/api/packs`)).json()) as {
          packs: Array<{ id: string }>;
        };
        assert.equal(packsAfter.packs.some(p => p.id === disposablePackID), false);

        // 5. Verify DELETE /api/operator/library/{sha256}: 401 without token, 200 with bearer token -> removed from API & disk.
        const unauthLibDel = await fetch(`${server.origin}/api/operator/library/${disposableSha}`, {
          method: "DELETE",
        });
        assert.equal(unauthLibDel.status, 401, "DELETE /api/operator/library/{sha256} without token must return 401");
        assert.equal(existsSync(disposableArchiveDir), true, "Unauthenticated delete must not remove archive from disk");

        const authLibDel = await fetch(`${server.origin}/api/operator/library/${disposableSha}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${operatorToken}` },
        });
        assert.equal(authLibDel.status, 200, "Authenticated DELETE /api/operator/library/{sha256} must return 200");
        const libDelBody = (await authLibDel.json()) as { deleted?: boolean | string; freedBytes?: number };
        assert.ok(libDelBody.deleted, `Expected truthy deleted field, got ${JSON.stringify(libDelBody)}`);
        assert.ok(
          typeof libDelBody.freedBytes === "number" && libDelBody.freedBytes > 0,
          `Expected freedBytes > 0, got ${JSON.stringify(libDelBody)}`,
        );
        assert.equal(existsSync(disposableArchiveDir), false, "Deleted archive directory must be removed from disk");

        const libAfter = (await (await fetch(`${server.origin}/api/library`)).json()) as {
          entries: Array<{ id: string }>;
        };
        assert.equal(libAfter.entries.some(e => e.id === disposableSha), false);

        // 6. Boot WAN-blocked headless Chromium, verify <link rel="manifest">, exercise lazy-loaded Library & Rig views, and assert 0 console/page/WAN errors.
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        const manifestHref = await page.evaluate<string>(
          'document.querySelector(\'link[rel="manifest"]\')?.getAttribute("href") ?? ""',
        );
        assert.match(manifestHref, /manifest\.webmanifest$/);

        await page.click('[data-view="library"]');
        await page.until('Boolean(document.querySelector("#view-library"))', "lazy-loaded LibraryView mounted");

        await page.click('[data-view="reference"]');
        await page.until('Boolean(document.querySelector("#view-reference"))', "lazy-loaded ReferenceView mounted");

        await page.assertZeroErrorsAndWANLeaks(server.origin);

        // 7. The installed app must reopen with the rig unreachable. The first load only precaches the shell, so
        // load once more under the service worker, which is what stores the hashed /chunks/*, then stop the server.
        await page.until(
          "navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller))",
          "service worker controls the page",
        );
        await page.goto(server.baseURL);
        await page.until('Boolean(document.querySelector(\'[data-view="library"]\'))', "app rendered under the service worker");
        await server.stop();
        await assert.rejects(fetch(`${server.origin}/health`), "Talus must be down for the offline relaunch");
        await page.goto(server.baseURL);
        await page.until('Boolean(document.querySelector(\'[data-view="library"]\'))', "app reopened from cache with Talus stopped");
      } finally {
        rmWorkDir(scratch);
        await page.close();
        await server.stop();
      }
    },
    120000,
  );
});
