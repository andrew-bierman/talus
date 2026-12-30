import { describe, expect, test } from "bun:test";
import type { CatalogRegion, LibraryEntry } from "@/lib/api";
import {
  filterCatalogRegions,
  filterLibraryEntries,
  normalizeLibrarySearch,
} from "./libraryFilter";

const ENTRIES: LibraryEntry[] = [
  {
    id: "co-leadville-basemap",
    title: "Cañon City & Leadville Basemap",
    role: "basemap",
    bytes: 42_000_000,
    sha256: "aaa",
    bounds: [-106.7, 38.9, -105.9, 39.5],
    license: "ODbL",
    attribution: "OpenStreetMap",
    source: "Protomaps",
    vintage: "2026-04",
  },
  {
    id: "co-mvum-san-isabel",
    title: "San Isabel MVUM Roads",
    role: "mvum",
    bytes: 8_500_000,
    sha256: "bbb",
    bounds: [-106.7, 38.9, -105.9, 39.5],
    license: "Public Domain",
    attribution: "USFS",
    source: "USFS Geodata",
    vintage: "2026-03",
  },
  {
    id: "co-3dep-terrain",
    title: "Sawatch Range 3DEP Terrain",
    role: "terrain",
    bytes: 120_000_000,
    sha256: "ccc",
    bounds: [-106.7, 38.9, -105.9, 39.5],
    license: "USGS",
    attribution: "USGS",
    source: "3DEP",
    vintage: "2025-12",
  },
];

const CATALOG: CatalogRegion[] = [
  {
    id: "colorado-leadville",
    name: "Leadville & Mosquito Range",
    subtitle: "Sawatch and Cañon City corridor",
    bounds: [-106.7, 38.9, -105.9, 39.5],
    estimatedBytes: 170_500_000,
    installed: true,
    installedLayers: ["mvum", "terrain"],
    recipeCommand: "scripts/prepare-region.sh colorado-leadville",
    datasets: [
      {
        role: "mvum",
        title: "San Isabel Motor Vehicle Use",
        estimatedBytes: 8_500_000,
        source: "USFS",
        license: "Public Domain",
        installed: true,
      },
      {
        role: "terrain",
        title: "3DEP Elevation",
        estimatedBytes: 120_000_000,
        source: "USGS",
        license: "Public Domain",
        installed: true,
      },
    ],
  },
  {
    id: "utah-moab",
    name: "Moab & La Sal Loop",
    subtitle: "San Rafael Swell BLM",
    bounds: [-110.5, 38.2, -109.1, 39.1],
    estimatedBytes: 95_000_000,
    installed: false,
    installedLayers: null,
    recipeCommand: "scripts/prepare-region.sh utah-moab",
    datasets: [
      {
        role: "land-management",
        title: "BLM Surface Management",
        estimatedBytes: 12_000_000,
        source: "BLM",
        license: "Public Domain",
        installed: false,
      },
    ],
  },
];

describe("libraryFilter normalization and filtering", () => {
  test("normalizes ASCII via fast path and strips Unicode combining diacritics", () => {
    expect(normalizeLibrarySearch("Leadville MVUM")).toBe("leadville mvum");
    expect(normalizeLibrarySearch("Cañon City — Sangre de Cristo")).toBe("canon city — sangre de cristo");
    expect(normalizeLibrarySearch("Élevation naïve café")).toBe("elevation naive cafe");
    expect(normalizeLibrarySearch("")).toBe("");
  });

  test("filters library entries by catalog tab, multi-token queries, role labels, and diacritics", () => {
    expect(filterLibraryEntries(ENTRIES, "available", "")).toEqual([]);
    expect(filterLibraryEntries(ENTRIES, "all", "   ")).toBe(ENTRIES);
    expect(filterLibraryEntries(ENTRIES, "installed", "")).toBe(ENTRIES);

    const canonMatches = filterLibraryEntries(ENTRIES, "all", normalizeLibrarySearch("canon odbl"));
    expect(canonMatches.map(e => e.id)).toEqual(["co-leadville-basemap"]);

    // Second lookup hits WeakMap cache with consistent results.
    const mvumMatches = filterLibraryEntries(ENTRIES, "installed", normalizeLibrarySearch("san isabel public domain"));
    expect(mvumMatches.map(e => e.id)).toEqual(["co-mvum-san-isabel"]);

    const noMatches = filterLibraryEntries(ENTRIES, "all", normalizeLibrarySearch("leadville usgs"));
    expect(noMatches).toEqual([]);
  });

  test("filters catalog regions across all/installed/available tabs and nested dataset metadata", () => {
    expect(filterCatalogRegions(null, "all", "moab")).toBeNull();
    expect(filterCatalogRegions(CATALOG, "all", "")).toBe(CATALOG);

    expect(filterCatalogRegions(CATALOG, "installed", "")?.map(r => r.id)).toEqual(["colorado-leadville"]);
    expect(filterCatalogRegions(CATALOG, "available", "")?.map(r => r.id)).toEqual(["utah-moab"]);

    expect(
      filterCatalogRegions(CATALOG, "all", normalizeLibrarySearch("canon motor"))?.map(r => r.id),
    ).toEqual(["colorado-leadville"]);

    expect(
      filterCatalogRegions(CATALOG, "available", normalizeLibrarySearch("blm land-management"))?.map(r => r.id),
    ).toEqual(["utah-moab"]);

    expect(
      filterCatalogRegions(CATALOG, "installed", normalizeLibrarySearch("moab")),
    ).toEqual([]);
  });
});
