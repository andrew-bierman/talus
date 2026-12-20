import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupCachedBinary,
  ensureTalusBinary,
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

describe("Optional engines operator workflow E2E", () => {
  test(
    "configures, verifies, preserves on failure, and rolls back Martin in WAN-blocked Chromium",
    async () => {
      const operatorToken = "e2e-optional-engines-token";
      const martinHealthyA = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/health") {
            return new Response("OK", { status: 200 });
          }
          return new Response("Not Found", { status: 404 });
        },
      });
      const martinHealthyB = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/catalog") {
            return Response.json({ tiles: {} }, { status: 200 });
          }
          return new Response("Not Found", { status: 404 });
        },
      });
      const failingMock = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          return new Response("upstream failure", { status: 500 });
        },
      });

      const healthyAURL = `http://127.0.0.1:${martinHealthyA.port}`;
      const healthyBURL = `http://127.0.0.1:${martinHealthyB.port}/catalog`;
      const failingURL = `http://127.0.0.1:${failingMock.port}`;

      const server = await startTalusServer({ operatorToken });
      let page: E2EPage | null = null;

      try {
        page = await browser.openPage({ width: 1440, height: 900 });
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        // 1. Open Rig view and verify Optional Engines shows Martin, Kiwix, and Valhalla with storage impact.
        await page.click('[data-view="reference"]');
        await page.until(
          'Boolean(document.querySelector("#optional-engines-section") && document.querySelector(\'[data-engine-card="martin"]\') && document.querySelector(\'[data-engine-card="kiwix"]\') && document.querySelector(\'[data-engine-card="valhalla"]\'))',
          "Optional Engines cards rendered",
        );

        const storageText = await page.evaluate<string>(
          'document.querySelector(\'[data-engine-storage="martin"]\')?.textContent?.trim() ?? ""',
        );
        assert.ok(storageText.length > 0 && storageText !== "0 B", `Expected measured Martin storage impact, got "${storageText}"`);

        // 2. Select External mode for Martin, enter healthy mock A URL, authorize with operator token, and click Verify Setup.
        await page.click('#engine-mode-martin [data-value="external"]');
        await page.fill("#engine-url-martin", healthyAURL);
        await page.click("#engine-verify-martin");

        // Token prompt appears because no operator token is in memory yet.
        await page.until('Boolean(document.querySelector("#engine-token-form-martin"))', "engine operator token prompt");
        await page.fill("#engine-token-input-martin", operatorToken);
        await page.submit("#engine-token-form-martin");

        await page.until(
          '(() => { const el = document.querySelector("#engine-status-martin"); const btn = document.querySelector("#engine-verify-martin"); return Boolean(el && !el.hidden && el.dataset.error === "false" && /Verified/i.test(el.textContent ?? "") && btn && !btn.disabled); })()',
          "dry-run verify succeeds",
        );

        // Dry-run Verify Setup must NOT mutate /api/capabilities yet.
        const capsBeforeSave = (await (await fetch(`${server.origin}/api/capabilities`)).json()) as {
          martin: { state: string; available: boolean; url?: string };
        };
        assert.equal(capsBeforeSave.martin.state, "unconfigured");

        // 3. Click Save & Verify -> wait for card state, Saved status message, and button idle before editing next URL.
        await page.click("#engine-save-martin");
        await page.until(
          `(() => {
            const card = document.querySelector('[data-engine-card="martin"]');
            const msg = document.querySelector("#engine-status-martin");
            const btn = document.querySelector("#engine-save-martin");
            return Boolean(
              card?.dataset.mode === "external" &&
              card?.dataset.status === "healthy" &&
              msg && !msg.hidden && msg.dataset.error === "false" &&
              /Saved/i.test(msg.textContent ?? "") &&
              (msg.textContent ?? "").includes(${JSON.stringify(healthyAURL)}) &&
              btn && !btn.disabled
            );
          })()`,
          "Martin card reflects external healthy state and mutation settled",
        );

        const capsAfterA = (await (await fetch(`${server.origin}/api/capabilities`)).json()) as {
          martin: { state: string; available: boolean; url?: string };
        };
        assert.equal(capsAfterA.martin.state, "ready");
        assert.equal(capsAfterA.martin.available, true);
        assert.equal(capsAfterA.martin.url, healthyAURL);

        // 4. Attempt update to failing 500 mock URL -> UI shows error AND active Martin config stays on healthyAURL.
        await page.fill("#engine-url-martin", failingURL);
        await page.click("#engine-save-martin");
        await page.until(
          '(() => { const el = document.querySelector("#engine-status-martin"); const btn = document.querySelector("#engine-save-martin"); return Boolean(el && !el.hidden && el.dataset.error === "true" && /500|verification failed/i.test(el.textContent ?? "") && btn && !btn.disabled); })()',
          "failing endpoint rejected with error status",
        );

        const enginesAfterFail = (await (await fetch(`${server.origin}/api/engines`)).json()) as {
          engines: Array<{ id: string; mode: string; url?: string; status: string }>;
        };
        const martinAfterFail = enginesAfterFail.engines.find(e => e.id === "martin");
        assert.equal(martinAfterFail?.mode, "external");
        assert.equal(martinAfterFail?.url, healthyAURL, "Failed update must preserve active healthy endpoint");
        assert.equal(martinAfterFail?.status, "healthy");

        // 5. Switch to healthy mock B (/catalog) and Save & Verify -> Rollback button targets healthy mock A.
        await page.fill("#engine-url-martin", healthyBURL);
        await page.click("#engine-save-martin");
        await page.until(
          `(() => {
            const el = document.querySelector("#engine-status-martin");
            const saveBtn = document.querySelector("#engine-save-martin");
            const rbBtn = document.querySelector("#engine-rollback-martin");
            return Boolean(
              el && !el.hidden && el.dataset.error === "false" &&
              /Saved/i.test(el.textContent ?? "") &&
              (el.textContent ?? "").includes(${JSON.stringify(healthyBURL)}) &&
              saveBtn && !saveBtn.disabled &&
              rbBtn && !rbBtn.disabled
            );
          })()`,
          "Martin updated to healthyBURL and Rollback button ready",
        );

        // 6. Click Rollback -> restores previous healthy mock A URL!
        await page.click("#engine-rollback-martin");
        await page.until(
          `(() => { const el = document.querySelector("#engine-status-martin"); return Boolean(el && !el.hidden && el.dataset.error === "false" && /Rolled back/i.test(el.textContent ?? "") && (el.textContent ?? "").includes(${JSON.stringify(healthyAURL)})); })()`,
          "Rollback restored healthyAURL",
        );

        const enginesAfterRollback = (await (await fetch(`${server.origin}/api/engines`)).json()) as {
          engines: Array<{ id: string; mode: string; url?: string; status: string; canRollback: boolean }>;
        };
        const martinRestored = enginesAfterRollback.engines.find(e => e.id === "martin");
        assert.equal(martinRestored?.mode, "external");
        assert.equal(martinRestored?.url, healthyAURL);
        assert.equal(martinRestored?.status, "healthy");
        assert.equal(martinRestored?.canRollback, false);

        const capsAfterRollback = (await (await fetch(`${server.origin}/api/capabilities`)).json()) as {
          martin: { state: string; available: boolean; url?: string };
        };
        assert.equal(capsAfterRollback.martin.state, "ready");
        assert.equal(capsAfterRollback.martin.url, healthyAURL);

        // 7. Zero console errors, zero page errors, zero CSP violations, zero WAN leaks.
        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        if (page) await page.close();
        await server.stop();
        martinHealthyA.stop(true);
        martinHealthyB.stop(true);
        failingMock.stop(true);
      }
    },
    90000,
  );
});
