import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  cleanupCachedBinary,
  ensureTalusBinary,
  startHeadlessBrowser,
  startTalusServer,
  type E2EPage,
} from "../tests/e2e/harness";

export interface VisualQaArgs {
  outDir: string;
  help: boolean;
}

export interface CapturedShot {
  name: string;
  path: string;
  theme: "day" | "night";
  viewport: "desktop" | "mobile";
  width: number;
  height: number;
  bytes: number;
}

export function parseVisualQaArgs(argv: readonly string[]): VisualQaArgs {
  let outDir = join(homedir(), ".cache", "talus-visual-qa");
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Flag --out requires a destination directory.");
      }
      outDir = resolve(next);
      i++;
    } else if (arg.startsWith("--out=")) {
      const val = arg.slice("--out=".length).trim();
      if (!val) throw new Error("Flag --out requires a destination directory.");
      outDir = resolve(val);
    } else {
      throw new Error(`Unknown argument "${arg}". Usage: bun scripts/visual-qa-web.ts [--out <dir>]`);
    }
  }

  return { outDir, help };
}

async function applyTheme(page: E2EPage, theme: "day" | "night"): Promise<void> {
  await page.evaluate(`(() => {
    const radio = document.querySelector('#theme-toggle [data-value="${theme}"]');
    if (radio instanceof HTMLElement) {
      radio.click();
      return;
    }
    const current = document.documentElement.dataset.theme || "day";
    if (current !== "${theme}") {
      const btn = document.querySelector("#theme-cycle-btn");
      if (btn instanceof HTMLElement) btn.click();
    }
  })()`);
  await page.until(
    `document.documentElement.dataset.theme === "${theme}"`,
    `theme switched to ${theme}`,
    10000,
  );
  await Bun.sleep(300);
}

async function capturePng(page: E2EPage, destPath: string): Promise<number> {
  const shot = (await page.call("Page.captureScreenshot", { format: "png" })) as { data?: string };
  if (!shot || typeof shot.data !== "string" || shot.data.length === 0) {
    throw new Error(`CDP Page.captureScreenshot returned empty payload for ${destPath}`);
  }
  const buf = Buffer.from(shot.data, "base64");
  writeFileSync(destPath, buf);
  return statSync(destPath).size;
}

export async function runVisualQa(outDir: string): Promise<CapturedShot[]> {
  // Enforce headless isolation so Chromium never opens windows on the primary desktop.
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;

  mkdirSync(outDir, { recursive: true });
  ensureTalusBinary();

  const server = await startTalusServer();
  const browser = await startHeadlessBrowser();
  const captured: CapturedShot[] = [];

  try {
    const specs: Array<{
      name: string;
      theme: "day" | "night";
      viewport: "desktop" | "mobile";
      width: number;
      height: number;
      mobile: boolean;
      deviceScaleFactor: number;
    }> = [
      {
        name: "daylight-desktop-1440x900.png",
        theme: "day",
        viewport: "desktop",
        width: 1440,
        height: 900,
        mobile: false,
        deviceScaleFactor: 1,
      },
      {
        name: "night-desktop-1440x900.png",
        theme: "night",
        viewport: "desktop",
        width: 1440,
        height: 900,
        mobile: false,
        deviceScaleFactor: 1,
      },
      {
        name: "daylight-mobile-390x844.png",
        theme: "day",
        viewport: "mobile",
        width: 390,
        height: 844,
        mobile: true,
        deviceScaleFactor: 2,
      },
      {
        name: "night-mobile-390x844.png",
        theme: "night",
        viewport: "mobile",
        width: 390,
        height: 844,
        mobile: true,
        deviceScaleFactor: 2,
      },
    ];

    for (const spec of specs) {
      const page = await browser.openPage({
        width: spec.width,
        height: spec.height,
        mobile: spec.mobile,
        deviceScaleFactor: spec.deviceScaleFactor,
      });
      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();
        await applyTheme(page, spec.theme);

        const destPath = join(outDir, spec.name);
        const bytes = await capturePng(page, destPath);
        await page.assertZeroErrorsAndWANLeaks(server.origin);

        captured.push({
          name: spec.name,
          path: destPath,
          theme: spec.theme,
          viewport: spec.viewport,
          width: spec.width,
          height: spec.height,
          bytes,
        });
      } finally {
        await page.close();
      }
    }

    const reportPath = join(outDir, "visual-qa-report.json");
    writeFileSync(
      reportPath,
      `${JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          outDir,
          screenshots: captured,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    return captured;
  } finally {
    await browser.stop();
    await server.stop();
    cleanupCachedBinary();
  }
}

if (import.meta.main) {
  try {
    const args = parseVisualQaArgs(process.argv.slice(2));
    if (args.help) {
      console.log("Usage: bun scripts/visual-qa-web.ts [--out <dir>]");
      console.log("Captures WAN-blocked headless Chromium Daylight + Night screenshots at 1440x900 and 390x844.");
      process.exit(0);
    }
    const shots = await runVisualQa(args.outDir);
    console.log(`Captured ${shots.length} WAN-blocked Talus visual QA screenshots in ${args.outDir}:`);
    for (const shot of shots) {
      console.log(`  - ${shot.name} (${shot.width}x${shot.height}, ${shot.theme}, ${(shot.bytes / 1024).toFixed(1)} KiB)`);
    }
  } catch (err) {
    console.error(`Visual QA failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
