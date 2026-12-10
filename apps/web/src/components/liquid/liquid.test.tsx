import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildRefractionMapDataURI,
  buildRefractionMapSVG,
  LIQUID_FILTER_IDS,
  LiquidGlassDefs,
  LiquidSheet,
  LiquidSlider,
  LiquidSurface,
  LiquidSwitch,
  LiquidTabBar,
  PRESET_REFRACTION_MAPS,
} from "./index";

describe("Liquid Glass SVG refraction & tactile primitives", () => {
  test("generates unique offline SVG <feDisplacementMap> filters with neutral rgb(128,128,128) interior plateau", () => {
    const ids = Object.values(LIQUID_FILTER_IDS);
    expect(new Set(ids).size).toBe(3);

    for (const preset of Object.values(PRESET_REFRACTION_MAPS)) {
      expect(preset.dataURI.startsWith("data:image/svg+xml,")).toBe(true);
      expect(preset.dataURI.includes("https://")).toBe(false);
      expect(preset.scale).toBeGreaterThanOrEqual(6);
      expect(preset.scale).toBeLessThanOrEqual(12);
    }

    const svg = buildRefractionMapSVG({ width: 320, height: 48, radius: 24, bezel: 8 });
    expect(svg).toContain('fill="rgb(128,128,128)"');
    expect(svg).toContain('stop-color="rgb(36,128,128)"');
    expect(svg).toContain('stop-color="rgb(220,128,128)"');
    expect(svg).toContain('stop-color="rgb(128,36,128)"');
    expect(svg).toContain('stop-color="rgb(128,220,128)"');
    expect(buildRefractionMapDataURI({ width: 100, height: 40, radius: 20 })).toContain(encodeURIComponent('rgb(128,128,128)'));

    const defsMarkup = renderToStaticMarkup(<LiquidGlassDefs />);
    expect(defsMarkup).toContain('id="talus-liquid-glass-defs"');
    for (const id of ids) {
      expect(defsMarkup).toContain(`id="${id}"`);
    }
    expect(defsMarkup).toContain("feDisplacementMap");
    expect(defsMarkup).toContain('xChannelSelector="R"');
    expect(defsMarkup).toContain('yChannelSelector="G"');
  });

  test("renders LiquidSurface, spring LiquidTabBar, LiquidSwitch, LiquidSlider, and desktop LiquidSheet", () => {
    const surfaceHtml = renderToStaticMarkup(
      <LiquidSurface variant="capsule" id="test-capsule">
        <span>39.2508° N</span>
      </LiquidSurface>,
    );
    expect(surfaceHtml).toContain('data-liquid-variant="capsule"');
    expect(surfaceHtml).toContain("glass-capsule liquid-surface");

    const tabsHtml = renderToStaticMarkup(
      <LiquidTabBar
        layoutId="workspace-nav-pill"
        ariaLabel="Workspace views"
        value="library"
        onChange={() => {}}
        items={[
          { value: "map", label: "Map", dataView: "map" },
          { value: "library", label: "Library", dataView: "library" },
        ]}
      />,
    );
    expect(tabsHtml).toContain('data-layout-id="workspace-nav-pill"');
    expect(tabsHtml).toContain('data-view="library"');
    expect(tabsHtml).toContain('aria-pressed="true"');

    const switchHtml = renderToStaticMarkup(
      <LiquidSwitch checked={true} label="Hillshade visibility" data-raster-role="terrain" onChange={() => {}} />,
    );
    expect(switchHtml).toContain('role="switch"');
    expect(switchHtml).toContain('aria-checked="true"');
    expect(switchHtml).toContain('data-liquid-switch="true"');
    expect(switchHtml).toContain('data-raster-role="terrain"');

    const sliderHtml = renderToStaticMarkup(
      <LiquidSlider value={65} label="Hillshade opacity" data-opacity-role="terrain" onChange={() => {}} />,
    );
    expect(sliderHtml).toContain('data-liquid-slider="true"');
    expect(sliderHtml).toContain('data-opacity-role="terrain"');
    expect(sliderHtml).toContain("65%");

    const sheetHtml = renderToStaticMarkup(
      <LiquidSheet id="layers-panel" open={true} onOpenChange={() => {}} title="Map Layers">
        <p>Layer list</p>
      </LiquidSheet>,
    );
    expect(sheetHtml).toContain('id="layers-panel"');
    expect(sheetHtml).toContain('data-liquid-sheet="desktop"');
  });
});
