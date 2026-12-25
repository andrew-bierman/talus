import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  cleanupHarness,
  ensureTalusBinary,
  startHeadlessBrowser,
  startTalusServer,
  type E2EPage,
} from "../tests/e2e/harness";

export type QaViewportId = "mobile" | "tablet" | "laptop" | "desktop";
export type QaTheme = "day" | "night";
export type QaAppearance = "light" | "dark";
export type QaView = "map" | "trips" | "library" | "reference";

export interface ViewportSpec {
  id: QaViewportId;
  width: number;
  height: number;
  mobile: boolean;
  deviceScaleFactor: number;
}

export interface DomCheckSummary {
  noHorizontalOverflow: boolean;
  docScrollWidth: number;
  bodyScrollWidth: number;
  innerWidth: number;
  innerHeight: number;
  singleRowTopHeader: boolean;
  zeroClippedInteractive: boolean;
  zeroOverlappingInteractive: boolean;
  interactiveCount: number;
  issues: string[];
}

export interface CapturedShot {
  name: string;
  path: string;
  viewport: QaViewportId;
  width: number;
  height: number;
  theme: QaTheme;
  appearance: QaAppearance;
  view: QaView;
  bytes: number;
  domChecks: DomCheckSummary;
}

export interface VisualQaArgs {
  outDir: string;
  clean: boolean;
  help: boolean;
}

export const VIEWPORT_MATRIX: readonly ViewportSpec[] = [
  { id: "mobile", width: 390, height: 844, mobile: true, deviceScaleFactor: 2 },
  { id: "tablet", width: 768, height: 1024, mobile: false, deviceScaleFactor: 2 },
  { id: "laptop", width: 1280, height: 800, mobile: false, deviceScaleFactor: 1 },
  { id: "desktop", width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 },
] as const;

export const THEME_MATRIX: readonly { theme: QaTheme; appearance: QaAppearance }[] = [
  { theme: "day", appearance: "light" },
  { theme: "night", appearance: "dark" },
] as const;

export const VIEW_MATRIX: readonly QaView[] = ["map", "trips", "library", "reference"] as const;

export function parseVisualQaArgs(argv: readonly string[]): VisualQaArgs {
  let outDir = join(homedir(), ".cache", "talus-visual-qa");
  let clean = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--clean") {
      clean = true;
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
      throw new Error(`Unknown argument "${arg}". Usage: bun scripts/visual-qa-web.ts [--out <dir>] [--clean]`);
    }
  }

  return { outDir, clean, help };
}

const REPORT_NAME = "visual-qa-report.json";

function shotName(vp: ViewportSpec, appearance: QaAppearance, view: QaView): string {
  return `${vp.id}-${vp.width}x${vp.height}-${appearance}-${view}.png`;
}

/** Removes earlier captures and the report. Other files in outDir stay, so --out may name any directory. */
export function cleanVisualQaOutput(outDir: string): string[] {
  if (!existsSync(outDir)) return [];
  const pattern = new RegExp(
    `^(${VIEWPORT_MATRIX.map(v => v.id).join("|")})-\\d+x\\d+-(${THEME_MATRIX.map(t => t.appearance).join("|")})-(${VIEW_MATRIX.join("|")})\\.png$`,
  );
  const removed = readdirSync(outDir).filter(name => name === REPORT_NAME || pattern.test(name));
  for (const name of removed) rmSync(join(outDir, name), { force: true });
  return removed.sort();
}

async function applyTheme(page: E2EPage, theme: QaTheme, appearance: QaAppearance): Promise<void> {
  await page.call("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: appearance },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });

  await page.evaluate(`(() => {
    const radio = document.querySelector('#theme-toggle [data-value="${theme}"]');
    if (radio instanceof HTMLElement) {
      radio.click();
      return;
    }
    const current = document.documentElement.dataset.theme || "day";
    if (current !== "${theme}") {
      const btn = document.querySelector("#theme-cycle-btn");
      if (btn instanceof HTMLElement) {
        btn.click();
        return;
      }
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
    }
  })()`);

  await page.until(
    `document.documentElement.dataset.theme === "${theme}"`,
    `theme switched to ${theme}`,
    10000,
  );
  await Bun.sleep(180);
}

async function switchToView(page: E2EPage, view: QaView): Promise<void> {
  await page.evaluate(`(() => {
    const root = document.querySelector("[data-active-view]");
    if (root && root.getAttribute("data-active-view") === "${view}") return;
    const btn = document.querySelector('nav[aria-label="Workspace"] button[data-view="${view}"]');
    if (!(btn instanceof HTMLElement)) {
      throw new Error('Missing workspace nav button for view "${view}"');
    }
    btn.click();
  })()`);

  const readyExpr =
    view === "map"
      ? `document.querySelector('[data-active-view="map"]') !== null && !document.querySelector("#panel-trips, #view-library, #view-reference") && document.querySelector('input[name="q"]') !== null`
      : view === "trips"
        ? `document.querySelector('[data-active-view="trips"]') !== null && document.querySelector("#panel-trips h2") !== null`
        : view === "library"
          ? `document.querySelector('[data-active-view="library"]') !== null && document.querySelector("#view-library h1") !== null`
          : `document.querySelector('[data-active-view="reference"]') !== null && document.querySelector("#view-reference h1") !== null`;

  await page.until(readyExpr, `view "${view}" mounted and settled`, 15000);

  await page.evaluate(`(() => {
    const scroller = document.querySelector("#view-library, #view-reference");
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0;
  })()`);

  // Allow layout, lazy chunk styles, and CSS transitions (such as scale-bar left shift) to finish settling.
  await page.evaluate(`new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const running = typeof document.getAnimations === "function"
        ? document.getAnimations().filter(a => a.playState === "running")
        : [];
      if (running.length === 0) {
        resolve(true);
        return;
      }
      Promise.allSettled(running.map(a => a.finished)).then(() => resolve(true));
      setTimeout(() => resolve(true), 320);
    }));
  })`);
  await Bun.sleep(240);
}

async function evaluateDomChecks(page: E2EPage, view: QaView): Promise<DomCheckSummary> {
  return page.evaluate<DomCheckSummary>(`(() => {
    const issues = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollWidth = document.documentElement.scrollWidth;
    const bodyScrollWidth = document.body ? document.body.scrollWidth : docScrollWidth;

    // 1. Horizontal overflow check (scrollWidth <= innerWidth).
    let noHorizontalOverflow = docScrollWidth <= vw && bodyScrollWidth <= vw;
    if (!noHorizontalOverflow) {
      issues.push(\`Page horizontal overflow: docScrollWidth=\${docScrollWidth}, bodyScrollWidth=\${bodyScrollWidth}, innerWidth=\${vw}\`);
    }
    for (const sel of ["#view-library", "#view-reference", "#panel-trips"]) {
      const panel = document.querySelector(sel);
      if (panel instanceof HTMLElement && panel.scrollWidth > panel.clientWidth + 1) {
        noHorizontalOverflow = false;
        issues.push(\`Container \${sel} overflows horizontally: scrollWidth=\${panel.scrollWidth} > clientWidth=\${panel.clientWidth}\`);
      }
    }

    const describeEl = (el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? \`#\${el.id}\` : "";
      const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 28);
      return \`\${tag}\${id}\${label ? \`("\${label}")\` : ""}\`;
    };

    const isVisible = (el) => {
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
      if (el.closest("[hidden], [aria-hidden='true'], .sr-only")) return false;
      if (el instanceof HTMLInputElement && el.type === "file") return false;
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const cs = getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
        cur = cur.parentElement;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 1 && r.height <= 1) return false;
      return r.width > 0 && r.height > 0;
    };

    const rectsOverlap = (a, b, tol = 1.5) => {
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return ox > tol && oy > tol;
    };

    // 2. Single-row top header check (Workspace Rail + active view top header).
    let singleRowTopHeader = true;

    const rail = document.querySelector('nav[aria-label="Workspace"]');
    const railSurface = rail ? rail.firstElementChild : null;
    // On < 768px ("trips"), Vaul opens a modal bottom sheet that sets aria-hidden="true" on sibling background landmarks.
    const modalSheetCoversRail = "${view}" === "trips" && vw < 768 && Boolean(rail && rail.closest('[aria-hidden="true"]'));
    if (!modalSheetCoversRail) {
      if (!(rail instanceof HTMLElement) || !(railSurface instanceof HTMLElement) || !isVisible(railSurface)) {
        singleRowTopHeader = false;
        issues.push("Workspace navigation rail is missing or hidden");
      } else {
        const railControls = [
          rail.querySelector('a[aria-label="Talus home"]'),
          ...Array.from(rail.querySelectorAll('button[data-view]')),
          rail.querySelector("#rail-shortcuts-btn"),
          rail.querySelector("#health-dot"),
        ].filter((el) => el && isVisible(el));

        if (railControls.length < 6 && vw >= 640) {
          singleRowTopHeader = false;
          issues.push(\`Expected >= 6 visible workspace rail items at width \${vw}, found \${railControls.length}\`);
        }
        const mids = railControls.map((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        });
        if (mids.length > 1 && Math.max(...mids) - Math.min(...mids) > 6) {
          singleRowTopHeader = false;
          issues.push(\`Workspace rail wrapped onto multiple rows (midY spread=\${(Math.max(...mids) - Math.min(...mids)).toFixed(1)}px)\`);
        }
      }
    }

    if ("${view}" === "map") {
      const searchInput = document.querySelector('input[name="q"]');
      const searchForm = searchInput ? searchInput.closest("form") : null;
      const regionBtn = document.querySelector("#region-popover-toggle");
      if (!(searchForm instanceof HTMLElement) || !isVisible(searchForm)) {
        singleRowTopHeader = false;
        issues.push("Map search omnibox form is missing or hidden");
      } else {
        const formRect = searchForm.getBoundingClientRect();
        const formControls = Array.from(searchForm.querySelectorAll("input, button")).filter(isVisible);
        const mids = formControls.map((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        });
        if (mids.length > 1 && Math.max(...mids) - Math.min(...mids) > 8) {
          singleRowTopHeader = false;
          issues.push("Map search omnibox controls wrapped onto multiple rows");
        }
        if (regionBtn instanceof HTMLElement && isVisible(regionBtn)) {
          const regRect = regionBtn.getBoundingClientRect();
          if (rectsOverlap(formRect, regRect)) {
            singleRowTopHeader = false;
            issues.push("Map search omnibox overlaps top-right region button");
          }
        }
        if (vw >= 1024 && railSurface instanceof HTMLElement) {
          const railRect = railSurface.getBoundingClientRect();
          if (rectsOverlap(formRect, railRect)) {
            singleRowTopHeader = false;
            issues.push("Map search omnibox overlaps top-center workspace rail");
          }
          if (regionBtn instanceof HTMLElement && isVisible(regionBtn) && rectsOverlap(railRect, regionBtn.getBoundingClientRect())) {
            singleRowTopHeader = false;
            issues.push("Top-center workspace rail overlaps top-right region button");
          }
        }
      }
    } else if ("${view}" === "trips") {
      const header = document.querySelector("#panel-trips header");
      const h2 = header ? header.querySelector("h2") : null;
      const closeBtn = header ? header.querySelector("button") : null;
      if (!(header instanceof HTMLElement) || !(h2 instanceof HTMLElement) || !(closeBtn instanceof HTMLElement)) {
        singleRowTopHeader = false;
        issues.push("Trips panel header, title, or close button missing");
      } else {
        const h2R = h2.getBoundingClientRect();
        const btnR = closeBtn.getBoundingClientRect();
        if (h2R.right > btnR.left + 2 || Math.abs((h2R.top + h2R.height / 2) - (btnR.top + btnR.height / 2)) > 26) {
          singleRowTopHeader = false;
          issues.push("Trips panel header wrapped or overlapped close button");
        }
      }
    } else if ("${view}" === "library" || "${view}" === "reference") {
      const sel = "${view}" === "library" ? "#view-library header" : "#view-reference header";
      const header = document.querySelector(sel);
      const h1 = header ? header.querySelector("h1") : null;
      const buttons = header ? Array.from(header.querySelectorAll("button")).filter(isVisible) : [];
      if (!(header instanceof HTMLElement) || !(h1 instanceof HTMLElement) || buttons.length === 0) {
        singleRowTopHeader = false;
        issues.push(\`\${sel} title or action buttons missing\`);
      } else {
        const h1R = h1.getBoundingClientRect();
        const btnRects = buttons.map((b) => b.getBoundingClientRect());
        const firstBtnLeft = Math.min(...btnRects.map((r) => r.left));
        if (h1R.right > firstBtnLeft + 2) {
          singleRowTopHeader = false;
          issues.push(\`\${sel} title overlaps or wraps past header action buttons\`);
        }
        if (btnRects.length > 1) {
          const btnMids = btnRects.map((r) => r.top + r.height / 2);
          if (Math.max(...btnMids) - Math.min(...btnMids) > 6) {
            singleRowTopHeader = false;
            issues.push(\`\${sel} action buttons wrapped onto multiple rows\`);
          }
        }
        if (vw >= 1024 && railSurface instanceof HTMLElement) {
          const railRect = railSurface.getBoundingClientRect();
          const hdrRect = header.getBoundingClientRect();
          if (railRect.bottom > hdrRect.top + 2) {
            singleRowTopHeader = false;
            issues.push(\`Top workspace rail overlaps \${sel} (railBottom=\${railRect.bottom.toFixed(1)}, headerTop=\${hdrRect.top.toFixed(1)})\`);
          }
        }
      }
    }

    // 3. Zero clipped or overlapping interactive elements.
    let zeroClippedInteractive = true;
    let zeroOverlappingInteractive = true;

    const findScrollParent = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const oy = getComputedStyle(cur).overflowY;
        if (oy === "auto" || oy === "scroll") return cur;
        cur = cur.parentElement;
      }
      return null;
    };

    const scopeSelectors =
      "${view}" === "library"
        ? ['nav[aria-label="Workspace"]', "#view-library"]
        : "${view}" === "reference"
          ? ['nav[aria-label="Workspace"]', "#view-reference"]
          : "${view}" === "trips" && vw < 768
            ? ["#panel-trips"]
            : ["body"];

    const interactiveSelector = 'button, a[href], input, select, textarea, [role="switch"], [role="tab"], [role="slider"]';
    const seen = new Set();
    const allInteractive = [];

    for (const rootSel of scopeSelectors) {
      const rootEl = document.querySelector(rootSel);
      if (!rootEl) continue;
      for (const node of Array.from(rootEl.querySelectorAll(interactiveSelector))) {
        if (seen.has(node) || !isVisible(node)) continue;
        if (getComputedStyle(node).pointerEvents === "none") continue;
        seen.add(node);
        allInteractive.push({ el: node, rootSel, rect: node.getBoundingClientRect(), scrollParent: findScrollParent(node) });
      }
    }

    const viewportVisibleInteractive = [];

    for (const item of allInteractive) {
      const { el, rect, scrollParent } = item;

      // Every visible interactive control must sit horizontally within [0, innerWidth].
      if (rect.left < -0.5 || rect.right > vw + 0.5) {
        zeroClippedInteractive = false;
        issues.push(\`Horizontally clipped control \${describeEl(el)}: left=\${rect.left.toFixed(1)}, right=\${rect.right.toFixed(1)}, vw=\${vw}\`);
      }

      if (!scrollParent) {
        // Non-scrolling HUD / chrome control must sit completely inside vertical viewport [0, innerHeight].
        if (rect.top < -0.5 || rect.bottom > vh + 0.5) {
          zeroClippedInteractive = false;
          issues.push(\`Vertically clipped fixed control \${describeEl(el)}: top=\${rect.top.toFixed(1)}, bottom=\${rect.bottom.toFixed(1)}, vh=\${vh}\`);
        }
        viewportVisibleInteractive.push(item);
      } else {
        const spRect = scrollParent.getBoundingClientRect();
        const visibleTop = Math.max(0, spRect.top);
        const visibleBottom = Math.min(vh, spRect.bottom);
        // Only include scrolled items that are currently within the scroll container's visible window.
        if (rect.bottom > visibleTop + 2 && rect.top < visibleBottom - 2) {
          if (rect.left < spRect.left - 1 || rect.right > spRect.right + 1) {
            zeroClippedInteractive = false;
            issues.push(\`Control \${describeEl(el)} clipped horizontally by scroll container\`);
          }
          viewportVisibleInteractive.push(item);
        }
      }
    }

    const sharesLayer = (a, b) => {
      if (a.rootSel !== b.rootSel) {
        // On full-page views ("library", "reference"), nav[aria-label="Workspace"] is a floating z-40 overlay bar
        // while #view-library / #view-reference scrolls underneath it; check each plane independently, and check
        // top-of-page clearance in singleRowTopHeader above.
        if ("${view}" === "library" || "${view}" === "reference") return false;
      }
      return true;
    };

    for (let i = 0; i < viewportVisibleInteractive.length; i++) {
      for (let j = i + 1; j < viewportVisibleInteractive.length; j++) {
        const a = viewportVisibleInteractive[i];
        const b = viewportVisibleInteractive[j];
        if (!sharesLayer(a, b)) continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (a.el.closest("label") && a.el.closest("label") === b.el.closest("label")) continue;
        if (rectsOverlap(a.rect, b.rect, 1.5)) {
          zeroOverlappingInteractive = false;
          issues.push(\`Overlapping interactive controls: \${describeEl(a.el)} [\${Math.round(a.rect.left)},\${Math.round(a.rect.top)} \${Math.round(a.rect.width)}x\${Math.round(a.rect.height)}] vs \${describeEl(b.el)} [\${Math.round(b.rect.left)},\${Math.round(b.rect.top)} \${Math.round(b.rect.width)}x\${Math.round(b.rect.height)}]\`);
        }
      }
    }

    // Floating HUD surface non-overlap check on map (all viewports) and trips (tablet/laptop/desktop >= 768px).
    if ("${view}" === "map" || ("${view}" === "trips" && vw >= 768)) {
      const surfaceCandidates = [
        { name: "workspace-rail", el: railSurface },
        { name: "search-omnibox", el: "${view}" === "map" ? document.querySelector('input[name="q"]')?.closest("form") : null },
        { name: "trips-panel", el: "${view}" === "trips" ? document.querySelector("#panel-trips") : null },
        { name: "region-pill", el: document.querySelector("#region-popover-toggle") },
        { name: "layers-3d-stack", el: document.querySelector("#layers-toggle")?.closest(".liquid-surface") },
        { name: "gps-theme-stack", el: document.querySelector("#theme-cycle-btn")?.closest(".liquid-surface") },
        { name: "field-hud", el: "${view}" === "map" ? document.querySelector("#hud-coords")?.closest(".liquid-surface") : null },
        { name: "maplibre-scale", el: document.querySelector(".maplibregl-ctrl-scale") },
        { name: "maplibre-zoom-compass", el: document.querySelector(".maplibregl-ctrl-bottom-right .maplibregl-ctrl-group") },
        { name: "map-credit", el: document.querySelector("#credit") },
      ].filter((item) => item.el instanceof HTMLElement && isVisible(item.el));

      for (let i = 0; i < surfaceCandidates.length; i++) {
        for (let j = i + 1; j < surfaceCandidates.length; j++) {
          const a = surfaceCandidates[i];
          const b = surfaceCandidates[j];
          const ra = a.el.getBoundingClientRect();
          const rb = b.el.getBoundingClientRect();
          if (rectsOverlap(ra, rb, 1.5)) {
            zeroOverlappingInteractive = false;
            issues.push(\`Floating HUD collision: \${a.name} [\${Math.round(ra.left)},\${Math.round(ra.top)} \${Math.round(ra.width)}x\${Math.round(ra.height)}] overlaps \${b.name} [\${Math.round(rb.left)},\${Math.round(rb.top)} \${Math.round(rb.width)}x\${Math.round(rb.height)}]\`);
          }
        }
      }
    }

    return {
      noHorizontalOverflow,
      docScrollWidth,
      bodyScrollWidth,
      innerWidth: vw,
      innerHeight: vh,
      singleRowTopHeader,
      zeroClippedInteractive,
      zeroOverlappingInteractive,
      interactiveCount: viewportVisibleInteractive.length,
      issues,
    };
  })()`);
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

export async function runVisualQa(outDir: string, options: { clean?: boolean } = {}): Promise<CapturedShot[]> {
  // Enforce headless isolation so Chromium never opens windows on the primary desktop.
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;

  if (options.clean) {
    cleanVisualQaOutput(outDir);
  }
  mkdirSync(outDir, { recursive: true });
  ensureTalusBinary();

  const server = await startTalusServer();
  const browser = await startHeadlessBrowser();
  const captured: CapturedShot[] = [];
  const failures: string[] = [];

  try {
    for (const vp of VIEWPORT_MATRIX) {
      const page = await browser.openPage({
        width: vp.width,
        height: vp.height,
        mobile: vp.mobile,
        deviceScaleFactor: vp.deviceScaleFactor,
      });

      try {
        await page.goto(server.baseURL);
        await page.waitForMapReady();

        for (const { theme, appearance } of THEME_MATRIX) {
          // Switch back to map first so #theme-toggle / #theme-cycle-btn and MapLibre style sync cleanly.
          await switchToView(page, "map");
          await applyTheme(page, theme, appearance);

          for (const view of VIEW_MATRIX) {
            await switchToView(page, view);
            const domChecks = await evaluateDomChecks(page, view);
            const name = shotName(vp, appearance, view);
            const destPath = join(outDir, name);
            const bytes = await capturePng(page, destPath);

            if (domChecks.issues.length > 0) {
              for (const issue of domChecks.issues) {
                failures.push(`[${vp.id} ${vp.width}x${vp.height} ${appearance} ${view}] ${issue}`);
              }
            }

            captured.push({
              name,
              path: destPath,
              viewport: vp.id,
              width: vp.width,
              height: vp.height,
              theme,
              appearance,
              view,
              bytes,
              domChecks,
            });
          }
        }

        await page.assertZeroErrorsAndWANLeaks(server.origin);
      } finally {
        await page.close();
      }
    }

    const reportPath = join(outDir, REPORT_NAME);
    writeFileSync(
      reportPath,
      `${JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          outDir,
          totalCaptures: captured.length,
          allChecksPassed: failures.length === 0,
          viewports: VIEWPORT_MATRIX.map(v => `${v.id} (${v.width}x${v.height})`),
          appearances: THEME_MATRIX.map(t => t.appearance),
          views: [...VIEW_MATRIX],
          failures,
          screenshots: captured,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    if (failures.length > 0) {
      throw new Error(
        `DOM layout checks failed on ${failures.length} check(s):\n  - ${failures.join("\n  - ")}`,
      );
    }

    return captured;
  } finally {
    await browser.stop();
    await server.stop();
    await cleanupHarness();
  }
}

if (import.meta.main) {
  try {
    const args = parseVisualQaArgs(process.argv.slice(2));
    if (args.help) {
      console.log("Usage: bun scripts/visual-qa-web.ts [--out <dir>] [--clean]");
      console.log(
        "Captures 32 WAN-blocked headless Chromium PNGs (390x844, 768x1024, 1280x800, 1440x900 x light/dark x map/trips/library/reference) with DOM layout checks.",
      );
      process.exit(0);
    }
    const shots = await runVisualQa(args.outDir, { clean: args.clean });
    console.log(
      `Captured ${shots.length} WAN-blocked Talus visual QA screenshots (all DOM checks passed) in ${args.outDir}:`,
    );
    for (const shot of shots) {
      console.log(
        `  - ${shot.name} (${shot.width}x${shot.height}, ${shot.appearance}, ${shot.view}, ${shot.domChecks.interactiveCount} controls, ${(shot.bytes / 1024).toFixed(1)} KiB)`,
      );
    }
  } catch (err) {
    console.error(`Visual QA failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
