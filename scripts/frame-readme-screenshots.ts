// Puts browser-window and phone frames around the README's web screenshots.
//
// Ported from Cirque's apps/web/scripts/frame-readme-screenshots.ts. Raw captures
// in docs/assets/ are never modified, so this can run again after they change.
//
// Usage: bun run readme:frames
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, startHeadlessBrowser } from "../tests/e2e/harness";

interface ScreenSpec {
  file: string;
  frame: "window" | "phone";
  label: string;
  width: number;
  height: number;
}

const ASSETS_DIR = join(REPO_ROOT, "docs/assets");
const OUTPUT_DIR = join(ASSETS_DIR, "framed");

const SCREENS: readonly ScreenSpec[] = [
  { file: "impeccable-daylight-map.png", frame: "window", label: "talus.local:8090", width: 1600, height: 1076 },
  { file: "terrain-3d-queenstown.png", frame: "window", label: "talus.local:8090", width: 1600, height: 1076 },
  { file: "impeccable-mobile.png", frame: "phone", label: "Talus on a phone", width: 745, height: 1426 },
];

const STYLES = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; font-family: "SF Pro Text", "Inter", system-ui, sans-serif; }
  body {
    display: flex; align-items: center; justify-content: center;
    background:
      radial-gradient(circle at 84% 12%, rgba(140, 180, 192, 0.24) 0%, rgba(140, 180, 192, 0) 42%),
      radial-gradient(circle at 20% 15%, #315644 0%, #172c23 52%, #0b1712 100%);
  }
  img { display: block; width: 100%; height: auto; }
  .window {
    width: 1456px; border-radius: 16px; overflow: hidden; background: #fff;
    box-shadow: 0 32px 80px rgba(4, 12, 8, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.16);
  }
  .titlebar {
    position: relative; height: 38px; background: #f5f2e9;
    border-bottom: 1px solid rgba(23, 44, 35, 0.1);
    display: flex; align-items: center; justify-content: center;
  }
  .lights { position: absolute; left: 16px; display: flex; gap: 8px; }
  .lights span { width: 12px; height: 12px; border-radius: 50%; }
  .url {
    height: 24px; min-width: 240px; padding: 0 14px; border-radius: 12px;
    display: inline-flex; align-items: center; justify-content: center;
    background: rgba(255, 255, 255, 0.85); border: 1px solid rgba(23, 44, 35, 0.1);
    font-size: 12px; font-weight: 500; color: #33473d;
  }
  .phone {
    width: 613px; padding: 14px; border-radius: 72px; background: #0b1220;
    box-shadow: 0 28px 60px rgba(4, 12, 8, 0.6), inset 0 0 0 2px rgba(226, 240, 255, 0.36);
  }
  .phone img { border-radius: 58px; }
`;

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

function buildFrameHtml(screen: ScreenSpec, dataUrl: string): string {
  const label = escapeHtml(screen.label);
  const image = `<img src="${dataUrl}" alt="${label}">`;
  const body =
    screen.frame === "phone"
      ? `<div class="phone">${image}</div>`
      : `<div class="window"><div class="titlebar"><div class="lights">
          <span style="background:#ff5f57"></span><span style="background:#febc2e"></span><span style="background:#28c840"></span>
        </div><div class="url">${label}</div></div>${image}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${STYLES}</style></head><body>${body}</body></html>`;
}

mkdirSync(OUTPUT_DIR, { recursive: true });
const browser = await startHeadlessBrowser();
try {
  for (const screen of SCREENS) {
    const page = await browser.openPage({ width: screen.width, height: screen.height, deviceScaleFactor: 1 });
    const png = readFileSync(join(ASSETS_DIR, screen.file)).toString("base64");
    const html = buildFrameHtml(screen, `data:image/png;base64,${png}`);
    await page.evaluate(`document.open(); document.write(${JSON.stringify(html)}); document.close();`);
    await page.until(
      "[...document.images].length === 1 && document.images[0].complete && document.images[0].naturalWidth > 0",
      `${screen.file} to load`,
    );
    const shot = (await page.call("Page.captureScreenshot", { format: "png" })) as { data?: string };
    if (!shot.data) throw new Error(`Empty capture for ${screen.file}`);
    const output = join(OUTPUT_DIR, screen.file);
    writeFileSync(output, Buffer.from(shot.data, "base64"));
    console.log(`Framed ${output}`);
    await page.close();
  }
} finally {
  await browser.stop();
}
