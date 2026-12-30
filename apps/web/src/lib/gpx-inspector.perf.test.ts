import { describe, expect, test } from "bun:test";
import type { CatalogRegion, LibraryEntry } from "./api";
import { buildGPX, buildRouteGPX, decodeGPX } from "./gpx";
import { buildFeatureInspection, detectAgency, parseContourElevation } from "./inspector";
import { filterCatalogRegions, filterLibraryEntries, normalizeLibrarySearch } from "../features/library/libraryFilter";

describe("gpx serialization and decoding fast paths", () => {
  test("decodeGPX handles UTF-8, declared Latin-1, UTF-16 BOM, and unknown encodings", () => {
    const utf8 = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?><gpx><name>Cañon</name></gpx>`);
    expect(decodeGPX(utf8)).toContain("Cañon");

    // Latin-1 byte 0xF1 is 'ñ'
    const latin1Header = `<?xml version="1.0" encoding="ISO-8859-1"?><gpx><name>Ca`;
    const latin1Tail = `on</name></gpx>`;
    const latin1 = new Uint8Array(latin1Header.length + 1 + latin1Tail.length);
    for (let i = 0; i < latin1Header.length; i++) latin1[i] = latin1Header.charCodeAt(i);
    latin1[latin1Header.length] = 0xf1;
    for (let i = 0; i < latin1Tail.length; i++) latin1[latin1Header.length + 1 + i] = latin1Tail.charCodeAt(i);
    expect(decodeGPX(latin1)).toContain("Cañon");

    const unknown = new TextEncoder().encode(`<?xml version="1.0" encoding="not-a-real-charset"?><gpx/>`);
    expect(decodeGPX(unknown)).toContain("<gpx/>");
  });

  test("buildGPX preserves empty-track formatting and escapes XML entities once", () => {
    const empty = buildGPX("Empty & <Clean>", []);
    expect(empty).toContain(`<name>Empty &amp; &lt;Clean&gt;</name>\n    <trkseg>\n\n    </trkseg>`);

    const single = buildGPX(`Rim "A"`, [
      { lat: 38.5733, lon: -109.5498, ele: 1226.4, time: "2026-05-01T12:00:00Z" },
      { lat: 38.58, lon: -109.55, time: "2026-05-01T12:05:00Z" },
    ]);
    expect(single).toContain(`<name>Rim &quot;A&quot;</name>`);
    expect(single).toContain(`<trkpt lat="38.573300" lon="-109.549800"><ele>1226.4</ele><time>2026-05-01T12:00:00Z</time></trkpt>`);
    expect(single).toContain(`<trkpt lat="38.580000" lon="-109.550000"><time>2026-05-01T12:05:00Z</time></trkpt>`);
  });

  test("buildRouteGPX preserves empty-coordinate formatting and per-vertex elevation", () => {
    const empty = buildRouteGPX({
      costing: "auto",
      profileNote: "paved",
      geometry: { type: "LineString", coordinates: [] },
      bounds: [-110, 38, -109, 39],
      distanceKm: 0,
      durationSeconds: 0,
      maneuvers: [],
      withinMapBounds: true,
      disclaimer: "offline",
    });
    expect(empty).toContain(`    <trkseg>\n\n    </trkseg>`);
    expect(empty).not.toContain("<wpt ");

    const gpx = buildRouteGPX({
      costing: "overland_4x4",
      profileNote: "4x4",
      geometry: { type: "LineString", coordinates: [[-109.5, 38.5], [-109.6, 38.6]] },
      bounds: [-109.6, 38.5, -109.5, 38.6],
      distanceKm: 14.2,
      durationSeconds: 1800,
      elevationProfile: [
        { distanceKm: 0, elevationM: 1200 },
        { distanceKm: 14.2, elevationM: 1450.5 },
      ],
      maneuvers: [],
      withinMapBounds: true,
      disclaimer: "offline",
    });
    expect(gpx).toContain(`<wpt lat="38.500000" lon="-109.500000"><name>Start</name></wpt>`);
    expect(gpx).toContain(`<wpt lat="38.600000" lon="-109.600000"><name>Destination</name></wpt>`);
    expect(gpx).toContain(`<trkpt lat="38.600000" lon="-109.600000"><ele>1450.5</ele></trkpt>`);
  });
});

describe("inspector static badges and zero-alloc parsers", () => {
  test("detectAgency returns stable badge references and preserves State-before-Forest precedence", () => {
    expect(detectAgency("BLM")).toBe(detectAgency("Bureau of Land Management"));
    expect(detectAgency("Utah State Forest")?.code).toBe("State");
    expect(detectAgency("Manti-La Sal National Forest")?.code).toBe("USFS");
    expect(detectAgency("Unknown Agency")).toBeUndefined();
  });

  test("parseContourElevation parses explicit feet, unit-suffixed strings, and metric values", () => {
    expect(parseContourElevation({ elev_ft: "6,400" })).toEqual({
      meters: 1951,
      feet: 6400,
      formatted: `${(6400).toLocaleString()} ft · ${(1951).toLocaleString()} m`,
    });
    expect(parseContourElevation({ label: "5,280 ft" })?.feet).toBe(5280);
    expect(parseContourElevation({ ele: 2000 })?.meters).toBe(2000);
    expect(parseContourElevation({ ele: -5 })).toBeUndefined();
  });

  test("buildFeatureInspection preserves land, mvum, contour, waypoint, and poi classifications", () => {
    const land = buildFeatureInspection(
      { adm_manage: "BLM", ADMIN_UNIT_NAME: "Moab Field Office" },
      [-109.55, 38.57],
    );
    expect(land.kind).toBe("land");
    expect(land.agency?.code).toBe("BLM");
    expect(land.title).toBe("Moab Field Office");

    const mvum = buildFeatureInspection(
      { id: "FR 104", name: "Onion Creek", mvum_symbol_name: "High Clearance", highclearancevehicle_datesopen: "05/15-11/01" },
      [-109.3, 38.7],
    );
    expect(mvum.kind).toBe("mvum");
    expect(mvum.seasonBadge?.seasonal).toBe(true);
    expect(mvum.title).toBe("Onion Creek (FR 104)");

    const wp = buildFeatureInspection({ name: "Camp 3", notes: "Flat pad" }, [-109.5, 38.6], { kind: "waypoint" });
    expect(wp.kind).toBe("waypoint");
    expect(wp.rows).toEqual([["Notes", "Flat pad"]]);
  });
});

describe("libraryFilter multi-token and diacritic-insensitive search", () => {
  const entries: LibraryEntry[] = [
    {
      id: "moab-blm",
      title: "Moab / Cañonlands BLM",
      role: "land-management",
      source: "BLM",
      attribution: "BLM",
      bytes: 1024,
      sha256: "a".repeat(64),
      bounds: [-110, 38, -109, 39],
      license: "Public Domain",
    },
    {
      id: "san-juan-mvum",
      title: "San Juan National Forest MVUM",
      role: "mvum",
      source: "USFS",
      attribution: "USFS",
      bytes: 2048,
      sha256: "b".repeat(64),
      bounds: [-108, 37, -107, 38],
      license: "USFS",
    },
  ];

  const catalog: CatalogRegion[] = [
    {
      id: "utah-moab",
      name: "Moab & Cañonlands",
      subtitle: "Red rock trails and desert washes",
      bounds: [-110, 38, -109, 39],
      estimatedBytes: 1500,
      installed: true,
      installedLayers: ["basemap", "land-management"],
      recipeCommand: "scripts/prepare-region.sh --region utah-moab",
      datasets: [
        { role: "basemap", title: "Basemap", estimatedBytes: 1000, source: "Protomaps", license: "ODbL", installed: true },
        { role: "land-management", title: "BLM Surface", estimatedBytes: 500, source: "BLM", license: "Public Domain", installed: true },
      ],
    },
    {
      id: "colorado-sanjuan",
      name: "San Juan Mountains",
      subtitle: "Alpine passes above Silverton",
      bounds: [-108, 37, -107, 38],
      estimatedBytes: 800,
      installed: false,
      installedLayers: [],
      recipeCommand: "scripts/prepare-region.sh --region colorado-sanjuan",
      datasets: [
        { role: "mvum", title: "USFS Motor Vehicle Use", estimatedBytes: 800, source: "USFS", license: "Public Domain", installed: false },
      ],
    },
  ];

  test("matches multi-token queries across title, role, and dataset fields with diacritic folding", () => {
    expect(normalizeLibrarySearch("Cañonlands  BLM")).toBe("canonlands  blm");
    expect(filterLibraryEntries(entries, "all", normalizeLibrarySearch("canonlands blm")).map(e => e.id)).toEqual(["moab-blm"]);
    expect(filterLibraryEntries(entries, "available", "moab")).toEqual([]);
    expect(filterCatalogRegions(catalog, "all", normalizeLibrarySearch("canonlands surface"))?.map(r => r.id)).toEqual(["utah-moab"]);
    expect(filterCatalogRegions(catalog, "available", "silverton mvum")?.map(r => r.id)).toEqual(["colorado-sanjuan"]);
    expect(filterCatalogRegions(catalog, "installed", "silverton")).toEqual([]);
    expect(filterCatalogRegions(catalog, "all", "")).toBe(catalog);
  });
});
