import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bounds, CatalogRegion, LibraryEntry } from "@/lib/api";
import { createTalusQueryClient } from "@/lib/queries";
import { computeMiniMapFrame, CoverageMiniMap, formatHemisphereCoord, groupArchivesByRegion } from "./CoverageMiniMap";
import { LayersPopover } from "@/features/map/LayersPopover";
import { LibraryView } from "./LibraryView";
import { TripsPanel } from "@/features/trips/TripsPanel";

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

  test("renders Offline Region Catalog, Build routing graph toggle, and archive/pack delete controls", () => {
    const queryClient = createTalusQueryClient();
    const sampleSHA = "a".repeat(64);
    const demSHA = "b".repeat(64);
    const basemapEntry = makeEntry({
      id: sampleSHA,
      sha256: sampleSHA,
      title: "Queenstown & Southern Alps, NZ Basemap",
      bounds: [168.35, -45.25, 169.10, -44.80],
    });
    const demEntry = makeEntry({
      id: demSHA,
      sha256: demSHA,
      role: "elevation-dem",
      title: "Queenstown & Southern Alps, NZ Elevation DEM",
      bounds: [168.35, -45.25, 169.10, -44.80],
      minZoom: 9,
      maxZoom: 11,
      bytes: 1_920_000,
    });
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(LibraryView, {
          entries: [basemapEntry, demEntry],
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
      ),
    );
    expect(html).toContain("Offline Region Catalog");
    expect(html).toContain("Terrain DEM");
    expect(html).toContain('id="custom-acquire-form"');

    const layersHtml = renderToStaticMarkup(
      createElement(LayersPopover, {
        basemaps: [basemapEntry],
        rasters: [],
        dems: [demEntry],
        overlays: [],
        activeBasemap: sampleSHA,
        viewBounds: [168.35, -45.25, 169.10, -44.80],
        controls: { [sampleSHA]: { visible: true, opacity: 1 } },
        open: true,
        onOpenChange: () => {},
        onSelectBasemap: () => {},
        onControl: () => {},
        emptyMessage: "",
        regions: [],
        activeRegionID: sampleSHA,
        onSelectRegion: () => {},
        theme: "day",
        onTheme: () => {},
        terrain3d: true,
        onTerrain3d: () => {},
        locate: { pending: false, active: false, onLocate: () => {}, onClear: () => {} },
        follow: { active: false, onToggle: () => {} },
      }),
    );
    expect(layersHtml).toContain('id="terrain-3d-toggle"');
    expect(layersHtml).toContain('aria-pressed="true"');
    expect(layersHtml).toContain('data-raster-role="elevation-dem"');
    expect(layersHtml).toContain("Terrain DEM");
    expect(html).toContain('id="custom-region-routing"');
    expect(html).toContain(`data-delete-archive="${sampleSHA}"`);
    expect(html).toContain("168.3500, -45.2500, 169.1000, -44.8000");
    expect(html).toContain(">45.0°S<");
    expect(html).toContain(">168.7°E<");

    const tripsHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(TripsPanel, {
          onClose: () => {},
        slicer: {
          mode: "viewport",
          onMode: () => {},
          bufferKm: 5,
          onBuffer: () => {},
          drawingBBox: false,
          drawnBounds: null,
          onToggleDraw: () => {},
          onClearDraw: () => {},
          target: [168.35, -45.25, 169.10, -44.80],
          targetHint: "",
          onPreview: () => {},
          onSlice: () => {},
          busy: false,
          status: { text: "", error: false },
          packs: [
            {
              id: "default",
              name: "Default Pack",
              bounds: [168.35, -45.25, 169.10, -44.80],
              bytes: 1_000_000,
              placeCount: 100,
              manifestUrl: "/trip-pack/manifest.json",
              createdAt: "",
              signed: true,
            },
            {
              id: "queenstown-slice",
              name: "Queenstown Weekend",
              bounds: [168.35, -45.25, 169.10, -44.80],
              bytes: 2_400_000,
              placeCount: 310,
              manifestUrl: "/packs/queenstown-slice/manifest.json",
              createdAt: "",
              signed: false,
            },
          ],
          onShowPack: () => {},
          onShowPackQR: () => {},
          onDeletePack: async () => ({ deleted: "queenstown-slice", freedBytes: 2_400_000 }),
        },
        waypoints: {
          waypoints: [],
          filterQuery: "",
          filterCategory: "all",
          onFilterQuery: () => {},
          onFilterCategory: () => {},
          onClearFilter: () => {},
          picked: null,
          picking: false,
          onPick: () => {},
          onCreate: async () => true,
          onFly: () => {},
          onRouteTo: () => {},
          onDelete: async () => "deleted" as const,
          status: { text: "", error: false },
        },
        tracks: {
          gpxName: null,
          gpxSaved: false,
          gpxStatus: { text: "", error: false },
          gpxTelemetry: null,
          onFile: () => {},
          onFocus: () => {},
          onClear: () => {},
          saveName: "",
          onSaveName: () => {},
          onSave: () => {},
          saveStatus: { text: "", error: false },
          tracks: [],
          onLoad: () => {},
          onDelete: async () => "deleted" as const,
        },
      }),
      ),
    );
    expect(tripsHtml).toContain('data-delete-pack="queenstown-slice"');
    expect(tripsHtml).not.toContain('data-delete-pack="default"');
    expect(tripsHtml).toContain('id="pack-filter"');
    expect(tripsHtml).toContain('id="pack-sort"');
    expect(tripsHtml).toContain('id="saved-packs-summary"');
    expect(tripsHtml).toContain("2 packs");
    expect(tripsHtml).toContain("410 places");
  });

  test("validates offline PWA manifest and zero-external-URL service worker", () => {
    const uiDir = join(import.meta.dir, "..", "..", "..", "..", "..", "ui");
    const manifest = JSON.parse(readFileSync(join(uiDir, "manifest.webmanifest"), "utf8")) as {
      name: string;
      short_name: string;
      display: string;
      theme_color: string;
      icons: Array<{ src: string; type: string }>;
    };
    expect(manifest.name).toContain("Talus");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toBe("#0b0d10");
    expect(manifest.icons.some(icon => icon.src === "/talus.svg")).toBe(true);
    expect(manifest.icons.some(icon => icon.src.startsWith("data:image/svg+xml"))).toBe(true);

    const swSource = readFileSync(join(import.meta.dir, "..", "..", "sw.ts"), "utf8");
    expect(swSource).not.toMatch(/https?:\/\//i);
    expect(swSource).not.toMatch(/\bany\b/);

    const sw = readFileSync(join(uiDir, "sw.js"), "utf8");
    expect(sw).not.toMatch(/https?:\/\//i);
    expect(sw).toContain('"/manifest.webmanifest"');
    expect(sw).toContain('"/chunks/"');
    expect(sw).toContain('"/api/"');
    expect(sw).toContain('"/archives/"');
    expect(sw).toContain('"/packs/"');
    expect(sw).toContain('"/trip-pack/"');
  });
});
