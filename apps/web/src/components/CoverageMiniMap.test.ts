import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogRegion, LibraryEntry } from "../lib/api";
import { CoverageMiniMap, groupArchivesByRegion } from "./CoverageMiniMap";

const SAMPLE_CATALOG: CatalogRegion[] = [
  {
    id: "leadville-central-rockies",
    name: "Leadville & Central Rockies, CO",
    subtitle: "Leadville, Twin Lakes & Mosquito Pass",
    bounds: [-106.65, 38.80, -105.95, 39.55],
    estimatedBytes: 80 * 1024 * 1024,
    installed: true,
    installedLayers: ["basemap", "contours"],
    datasets: [],
    recipeCommand: "",
  },
  {
    id: "moab-se-utah",
    name: "Moab & Canyonlands Rim, UT",
    subtitle: "Moab, White Rim & La Sal Mountains",
    bounds: [-109.95, 38.30, -109.15, 38.90],
    estimatedBytes: 89 * 1024 * 1024,
    installed: true,
    installedLayers: ["basemap"],
    datasets: [],
    recipeCommand: "",
  },
  {
    id: "colorado-statewide",
    name: "Colorado Statewide Backcountry",
    subtitle: "Full state reference",
    bounds: [-109.06, 36.99, -102.04, 41.00],
    estimatedBytes: 1024 * 1024 * 1024,
    installed: false,
    installedLayers: [],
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
  test("groups Leadville and Moab archives into smallest matching catalog regions sorted by role", () => {
    const entries: LibraryEntry[] = [
      makeEntry({
        id: "leadville-contours.pmtiles",
        title: "USGS 3DEP 40 ft Contours",
        role: "contours",
        bytes: 11_000_000,
        bounds: [-106.65, 38.80, -105.95, 39.55],
      }),
      makeEntry({
        id: "leadville-basemap.pmtiles",
        title: "Protomaps Vector Basemap",
        role: "basemap",
        bytes: 14_000_000,
        bounds: [-106.65, 38.80, -105.95, 39.55],
      }),
      makeEntry({
        id: "moab-basemap.pmtiles",
        title: "Moab Vector Basemap",
        role: "basemap",
        bytes: 12_000_000,
        bounds: [-109.95, 38.30, -109.15, 38.90],
      }),
    ];

    const groups = groupArchivesByRegion(entries, SAMPLE_CATALOG);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.id).toBe("leadville-central-rockies");
    expect(groups[0]?.title).toBe("Leadville & Central Rockies, CO");
    expect(groups[0]?.totalBytes).toBe(25_000_000);
    expect(groups[0]?.entries.map(e => e.role)).toEqual(["basemap", "contours"]);
    expect(groups[1]?.id).toBe("moab-se-utah");
  });

  test("derives clean fallback group when catalog is absent", () => {
    const entries: LibraryEntry[] = [
      makeEntry({
        id: "owens-basemap.pmtiles",
        title: "Eastern Sierra Basemap",
        role: "basemap",
        bounds: [-118.9, 36.4, -118.0, 37.9],
      }),
      makeEntry({
        id: "owens-hillshade.pmtiles",
        title: "Eastern Sierra Hillshade",
        role: "terrain",
        bounds: [-118.9, 36.4, -118.0, 37.9],
      }),
    ];

    const groups = groupArchivesByRegion(entries, null);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe("Eastern Sierra");
    expect(groups[0]?.entries).toHaveLength(2);
  });
});

describe("CoverageMiniMap", () => {
  test("renders offline CO/UT state reference polygons and target bbox rectangle", () => {
    const html = renderToStaticMarkup(
      createElement(CoverageMiniMap, {
        bounds: [-109.95, 38.30, -109.15, 38.90],
        installed: false,
        label: "Moab & Canyonlands Rim, UT",
      }),
    );
    expect(html).toContain("<svg");
    expect(html).toContain("Coverage locator for Moab &amp; Canyonlands Rim, UT");
    expect(html).toContain(">UT<");
    expect(html).toContain(">CO<");
    expect(html).toContain("<rect");
  });
});
