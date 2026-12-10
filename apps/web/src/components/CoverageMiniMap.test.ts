import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bounds, CatalogRegion, LibraryEntry } from "../lib/api";
import { computeMiniMapFrame, CoverageMiniMap, formatHemisphereCoord, groupArchivesByRegion } from "./CoverageMiniMap";
import { LibraryView } from "./LibraryView";

const GLOBAL_CATALOG: CatalogRegion[] = [
  {
    id: "olympic-peninsula-wa",
    name: "Olympic Peninsula, WA",
    subtitle: "Hoh Rainforest, Hurricane Ridge & Pacific Coast",
    bounds: [-124.30, 47.60, -123.30, 48.20],
    estimatedBytes: 82 * 1024 * 1024,
    installed: true,
    installedLayers: ["basemap", "contours"],
    datasets: [],
    recipeCommand: "",
  },
  {
    id: "chamonix-mont-blanc-fr",
    name: "Chamonix-Mont-Blanc, FR",
    subtitle: "Mont Blanc Massif & Aiguilles Rouges",
    bounds: [6.70, 45.80, 7.05, 46.05],
    estimatedBytes: 54 * 1024 * 1024,
    installed: false,
    installedLayers: [],
    datasets: [],
    recipeCommand: "",
  },
  {
    id: "el-chalten-patagonia-ar",
    name: "El Chaltén & Fitz Roy, AR",
    subtitle: "Southern Patagonian Ice Field & Los Glaciares",
    bounds: [-73.15, -49.45, -72.75, -49.15],
    estimatedBytes: 49 * 1024 * 1024,
    installed: false,
    installedLayers: [],
    datasets: [],
    recipeCommand: "",
  },
  {
    id: "queenstown-southern-alps-nz",
    name: "Queenstown & Southern Alps, NZ",
    subtitle: "Wakatipu Basin, Remarkables & Rees-Dart",
    bounds: [168.35, -45.25, 169.10, -44.80],
    estimatedBytes: 68 * 1024 * 1024,
    installed: true,
    installedLayers: ["basemap"],
    datasets: [],
    recipeCommand: "",
  },
];

function makeEntry(partial: Partial<LibraryEntry> & Pick<LibraryEntry, "id" | "title" | "bounds">): LibraryEntry {
  return {
    source: "https://example.invalid/source",
    attribution: "OpenStreetMap contributors",
    license: "ODbL-1.0",
    bytes: 10 * 1024 * 1024,
    sha256: "0".repeat(64),
    role: "basemap",
    ...partial,
  };
}

describe("groupArchivesByRegion", () => {
  test("groups Northern/Western and Southern/Eastern hemisphere archives into matching catalog regions sorted by role", () => {
    const entries: LibraryEntry[] = [
      makeEntry({
        id: "olympic-contours.pmtiles",
        title: "Olympic Peninsula, WA Contours (20 m)",
        role: "contours",
        bytes: 11_000_000,
        bounds: [-124.30, 47.60, -123.30, 48.20],
      }),
      makeEntry({
        id: "olympic-basemap.pmtiles",
        title: "Protomaps Vector Basemap",
        role: "basemap",
        bytes: 14_000_000,
        bounds: [-124.30, 47.60, -123.30, 48.20],
      }),
      makeEntry({
        id: "queenstown-basemap.pmtiles",
        title: "Queenstown Vector Basemap",
        role: "basemap",
        bytes: 12_000_000,
        bounds: [168.35, -45.25, 169.10, -44.80],
      }),
    ];

    const groups = groupArchivesByRegion(entries, GLOBAL_CATALOG);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.id).toBe("olympic-peninsula-wa");
    expect(groups[0]?.title).toBe("Olympic Peninsula, WA");
    expect(groups[0]?.totalBytes).toBe(25_000_000);
    expect(groups[0]?.entries.map(e => e.role)).toEqual(["basemap", "contours"]);
    expect(groups[1]?.id).toBe("queenstown-southern-alps-nz");
  });

  test("derives clean fallback group when catalog is absent", () => {
    const entries: LibraryEntry[] = [
      makeEntry({
        id: "fiordland-basemap.pmtiles",
        title: "Fiordland Coast Basemap",
        role: "basemap",
        bounds: [166.4, -46.1, 168.1, -44.5],
      }),
      makeEntry({
        id: "fiordland-hillshade.pmtiles",
        title: "Fiordland Coast Hillshade",
        role: "terrain",
        bounds: [166.4, -46.1, 168.1, -44.5],
      }),
    ];

    const groups = groupArchivesByRegion(entries, null);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe("Fiordland Coast");
    expect(groups[0]?.entries).toHaveLength(2);
  });
});

describe("CoverageMiniMap across all four hemispheres", () => {
  test("centers adaptive graticule frames and renders N/S and E/W coordinate labels for NW, NE, SW, and SE regions", () => {
    const cases: Array<{
      quadrant: string;
      label: string;
      bounds: Bounds;
      expectedLat: string;
      expectedLon: string;
    }> = [
      {
        quadrant: "NW",
        label: "Olympic Peninsula, WA",
        bounds: [-124.30, 47.60, -123.30, 48.20],
        expectedLat: "47.9°N",
        expectedLon: "123.8°W",
      },
      {
        quadrant: "NE",
        label: "Chamonix-Mont-Blanc, FR",
        bounds: [6.70, 45.80, 7.05, 46.05],
        expectedLat: "45.9°N",
        expectedLon: "6.9°E",
      },
      {
        quadrant: "SW",
        label: "El Chaltén & Fitz Roy, AR",
        bounds: [-73.15, -49.45, -72.75, -49.15],
        expectedLat: "49.3°S",
        expectedLon: "73.0°W",
      },
      {
        quadrant: "SE",
        label: "Queenstown & Southern Alps, NZ",
        bounds: [168.35, -45.25, 169.10, -44.80],
        expectedLat: "45.0°S",
        expectedLon: "168.7°E",
      },
    ];

    expect(formatHemisphereCoord(-45.025, "N", "S", 1)).toBe("45.0°S");
    expect(formatHemisphereCoord(168.725, "E", "W", 1)).toBe("168.7°E");

    for (const item of cases) {
      const computed = computeMiniMapFrame(item.bounds);
      expect(computed.frame[0]).toBeLessThan(item.bounds[0]);
      expect(computed.frame[2]).toBeGreaterThan(item.bounds[2]);
      expect(computed.frame[1]).toBeLessThan(item.bounds[1]);
      expect(computed.frame[3]).toBeGreaterThan(item.bounds[3]);
      expect(computed.meridians.length).toBeGreaterThanOrEqual(1);
      expect(computed.parallels.length).toBeGreaterThanOrEqual(1);

      const html = renderToStaticMarkup(
        createElement(CoverageMiniMap, {
          bounds: item.bounds,
          installed: item.quadrant === "SE",
          label: item.label,
        }),
      );
      expect(html).toContain("<svg");
      expect(html).toContain(`>${item.expectedLat}<`);
      expect(html).toContain(`>${item.expectedLon}<`);
      expect(html).not.toContain(">UT<");
      expect(html).not.toContain(">CO<");
    }
  });

  test("renders Offline Region Catalog and pre-fills Acquire Custom Region from drawn map BBox", () => {
    const html = renderToStaticMarkup(
      createElement(LibraryView, {
        entries: [],
        unavailable: 0,
        collections: null,
        activeCollection: undefined,
        catalog: GLOBAL_CATALOG,
        drawnBounds: [168.35, -45.25, 169.10, -44.80],
        onStartBBoxDraw: () => {},
        onPreview: () => {},
        onAcquired: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain("Offline Region Catalog");
    expect(html).toContain('id="custom-acquire-form"');
    expect(html).toContain("168.3500, -45.2500, 169.1000, -44.8000");
    expect(html).toContain(">45.0°S<");
    expect(html).toContain(">168.7°E<");
  });
});
