import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupHarness,
  createDeterministicAcquireStub,
  ensureTalusBinary,
  makeWorkDir,
  rmWorkDir,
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

const text = (selector: string) => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? "")`;

describe("Planning: custom regions and routes with stops", () => {
  test(
    "a custom region is checked in the form, then downloaded exactly as entered",
    async () => {
      const workDir = makeWorkDir("custom-region-");
      const stub = createDeterministicAcquireStub(workDir, ensureTalusBinary());
      writeFileSync(stub.modeFile, "complete");
      const server = await startTalusServer({ operatorToken: "planning-token", acquireScript: stub.scriptPath });
      const page = await browser.openPage();
      const refused = async (reason: RegExp) => {
        await page.submit("#custom-acquire-form");
        await page.until(`${reason}.test(${text("#custom-region-error")})`, `refused: ${reason}`, 5000);
      };
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click('[data-view="library"]');
        await page.click("#custom-region-toggle");
        await page.fill("#custom-region-bbox", "-109.9, 38.4, -109.3, 38.8");
        await refused(/Enter a title/);
        await page.fill("#custom-region-title", "Moab: Slickrock & Sand Flats");
        await page.fill("#custom-region-bbox", "-109.9, 38.4, somewhere");
        await refused(/Enter bounds as/);
        await page.fill("#custom-region-bbox", "-109.9, 38.4, -103.8, 38.8");
        await refused(/6° × 6° or smaller/);
        assert.equal(await page.evaluate('Boolean(document.querySelector("#operator-token-panel"))'), false, "a refused form asks for no token");

        await page.fill("#custom-region-bbox", "-109.9, 38.4, -109.3, 38.8");
        await page.click("#custom-region-routing");
        await page.submit("#custom-acquire-form");
        await page.until('Boolean(document.querySelector("#operator-token-panel"))', "token prompt");
        assert.equal(existsSync(stub.argsFile), false, "nothing runs before the form is valid and authorized");
        await page.fill("#operator-token-input", server.operatorToken);
        await page.submit("#operator-token-panel");
        for (let waited = 0; !existsSync(stub.argsFile) && waited < 20_000; waited += 100) await Bun.sleep(100);

        const args = readFileSync(stub.argsFile, "utf8").trimEnd().split("\n");
        const value = (flag: string) => args[args.indexOf(flag) + 1];
        assert.equal(value("--region"), "custom");
        assert.equal(value("--id"), "moab-slickrock-sand-flats");
        assert.equal(value("--bbox"), "-109.900000,38.400000,-109.300000,38.800000");
        assert.equal(value("--title"), "Moab: Slickrock & Sand Flats");
        assert.ok(args.includes("--with-routing-pbf"), `routing was asked for: ${args}`);
        assert.equal(args.includes("--skip-aerial"), false);
      } finally {
        await page.close();
        await server.stop();
        rmWorkDir(workDir);
      }
    },
    120000,
  );

  test(
    "a route goes through its stops in the order shown",
    async () => {
      const asked: { lat: number; lon: number }[][] = [];
      const valhalla = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const { pathname } = new URL(req.url);
          if (pathname === "/status") return Response.json({ version: "3.5.1" });
          if (pathname === "/height") return Response.json({ range_height: [] });
          const { locations } = (await req.json()) as { locations: { lat: number; lon: number }[] };
          asked.push(locations.map(({ lat, lon }) => ({ lat, lon })));
          const summary = { length: 1.4, time: 120 };
          // Polyline6 of 39.25,-106.29 to 39.26,-106.3.
          const leg = { summary, shape: "_yfejA~`ytiE_pR~oR", maneuvers: [{ instruction: "Drive.", ...summary }] };
          return Response.json({ trip: { summary, legs: locations.slice(1).map(() => leg) } });
        },
      });
      const server = await startTalusServer({ routingURL: `http://127.0.0.1:${valhalla.port}` });
      const page = await browser.openPage();
      const shown = () => page.evaluate<string[]>('Array.from(document.querySelectorAll("#route-form input[name]"), i => i.value).filter(v => v.includes(","))');
      const rowButton = (input: string, label: string) =>
        page.evaluate(`document.querySelector("${input}").parentElement.querySelector('[aria-label="${label}"]').click()`);
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await page.click("#route-toggle");
        await page.fill("#route-start", "-106.29, 39.25");
        await page.fill("#route-end", "-106.30, 39.26");
        for (const [index, stop] of ["-106.31, 39.27", "-106.32, 39.28", "-106.33, 39.29"].entries()) {
          await page.click("#route-add-stop");
          await page.until(`Boolean(document.querySelector("#route-stop-${index + 1}"))`, "stop added");
          await page.fill(`#route-stop-${index + 1}`, stop);
        }
        await rowButton("#route-stop-3", "Move stop up");
        await page.until('document.querySelector("#route-stop-2").value === "-106.33, 39.29"', "stop moved up");
        await rowButton("#route-stop-1", "Remove intermediate stop");
        await page.until('!document.querySelector("#route-stop-3")', "stop removed");
        assert.deepEqual(await shown(), ["-106.29, 39.25", "-106.33, 39.29", "-106.32, 39.28", "-106.30, 39.26"]);

        await page.submit("#route-form");
        await page.until('document.querySelectorAll("#route-legs li").length === 3', "a leg between each pair of stops");
        assert.deepEqual(asked, [
          [
            { lat: 39.25, lon: -106.29 },
            { lat: 39.29, lon: -106.33 },
            { lat: 39.28, lon: -106.32 },
            { lat: 39.26, lon: -106.3 },
          ],
        ]);
      } finally {
        await page.close();
        await server.stop();
        valhalla.stop(true);
      }
    },
    120000,
  );
});
