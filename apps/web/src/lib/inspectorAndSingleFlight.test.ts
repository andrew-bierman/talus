import { describe, expect, test } from "bun:test";
import type { LibraryEntry } from "./api";
import { buildFeatureInspection, detectAgency, parseContourElevation } from "./inspector";
import { createSingleFlight } from "./singleFlight";
import {
  categoryColor,
  categoryLabel,
  DEFAULT_WAYPOINT_COLOR,
  normalizeWaypointCategory,
  WAYPOINT_CATEGORIES,
  waypointCategory,
} from "./waypointMeta";

describe("inspector agency detection, contour elevation parsing, and feature classification", () => {
  test("detectAgency classifies federal, state, wildlife, private, and unknown managers accurately", () => {
    expect(detectAgency("BLM")?.code).toBe("BLM");
    expect(detectAgency("Bureau of Land Management")?.code).toBe("BLM");
    expect(detectAgency("FS")?.code).toBe("USFS");
    expect(detectAgency("San Isabel National Forest")?.code).toBe("USFS");
    expect(detectAgency("National Park Service")?.code).toBe("NPS");
    expect(detectAgency("SITLA Trust")?.code).toBe("State");
    // State Forest must classify as State, not USFS.
    expect(detectAgency("Colorado State Forest")?.code).toBe("State");
    expect(detectAgency("BOR")?.code).toBe("USFW");
    expect(detectAgency("National Wildlife Refuge")?.code).toBe("USFW");
    expect(detectAgency("PVT")?.code).toBe("Private");
    expect(detectAgency("   ")).toBeUndefined();
    expect(detectAgency("County Water Board")).toBeUndefined();
  });

  test("parseContourElevation handles explicit feet, metric values, feet suffixes, and invalid inputs", () => {
    expect(parseContourElevation({ elev_ft: 10000 })).toEqual({
      meters: 3048,
      feet: 10000,
      formatted: "10,000 ft · 3,048 m",
    });
    expect(parseContourElevation({ ele: 3500 })).toEqual({
      meters: 3500,
      feet: 11483,
      formatted: "11,483 ft · 3,500 m",
    });
    expect(parseContourElevation({ label: "11,200 ft" })).toEqual({
      meters: 3414,
      feet: 11200,
      formatted: "11,200 ft · 3,414 m",
    });
    expect(parseContourElevation({ ele: "0" })).toBeUndefined();
    expect(parseContourElevation({ ele: -50 })).toBeUndefined();
    expect(parseContourElevation({ ele: "N/A" })).toBeUndefined();
    expect(parseContourElevation({})).toBeUndefined();
  });

  test("buildFeatureInspection formats waypoint, mvum, contour, land, and poi features", () => {
    const wp = buildFeatureInspection(
      { name: "  Halfmoon Creek  ", notes: "Good water filter spot" },
      [-106.41, 39.18],
      { kind: "waypoint" },
    );
    expect(wp.kind).toBe("waypoint");
    expect(wp.title).toBe("Halfmoon Creek");
    expect(wp.rows).toEqual([["Notes", "Good water filter spot"]]);

    const mvum = buildFeatureInspection(
      {
        name: "Hagerman Pass",
        route_num: "105",
        mvum_symbol_name: "Roads Open to High-Clearance Vehicles",
        highclearancevehicle_datesopen: "06/15-10/15",
        operationalmaintlevel: "2 - High Clearance Vehicles",
        districtname: "Leadville Ranger District",
      },
      [-106.46, 39.26],
    );
    expect(mvum.kind).toBe("mvum");
    expect(mvum.title).toBe("Hagerman Pass (105)");
    expect(mvum.agency?.code).toBe("USFS");
    expect(mvum.seasonBadge).toEqual({ label: "Seasonal", seasonal: true });
    expect(mvum.rows).toContainEqual(["Route #", "105"]);
    expect(mvum.rows).toContainEqual(["Open dates", "06/15-10/15"]);
    expect(mvum.rows).toContainEqual(["Maintenance", "2 - High Clearance Vehicles"]);
    expect(mvum.rows).toContainEqual(["Ranger district", "Leadville Ranger District"]);

    const yearRoundMvum = buildFeatureInspection(
      { id: "FR-400", passengervehicle_datesopen: "01/01-12/31" },
      [-106.3, 39.2],
    );
    expect(yearRoundMvum.title).toBe("USFS Route FR-400");
    expect(yearRoundMvum.seasonBadge).toEqual({ label: "Year-round", seasonal: false });

    const contourEntry = { role: "contours", vintage: "2025-Q4" } as LibraryEntry;
    const contour = buildFeatureInspection({ ele: 3600 }, [-106.3, 39.25], { entry: contourEntry });
    expect(contour.kind).toBe("contour");
    expect(contour.subtitle).toBe("USGS 3DEP Index Contour");
    expect(contour.rows).toEqual([
      ["Elevation", "11,811 ft · 3,600 m"],
      ["Source", "2025-Q4"],
    ]);

    const intermediateContour = buildFeatureInspection({ ele: 3620 }, [-106.3, 39.25]);
    expect(intermediateContour.kind).toBe("contour");
    expect(intermediateContour.subtitle).toBe("USGS 3DEP Intermediate Contour");

    // Unrecognized managing agency stays unbadged instead of defaulting to BLM.
    const unknownLand = buildFeatureInspection(
      { adm_manage: "Municipal Watershed Trust", unit_name: "Leadville Reservoir" },
      [-106.28, 39.26],
    );
    expect(unknownLand.kind).toBe("land");
    expect(unknownLand.agency).toBeUndefined();
    expect(unknownLand.title).toBe("Leadville Reservoir");
    expect(unknownLand.rows).toContainEqual(["Managing agency", "Municipal Watershed Trust"]);

    const poi = buildFeatureInspection(
      { "name:en": "Mount Elbert", kind: "peak", kind_detail: "mountain_peak", ele: 4401 },
      [-106.445, 39.117],
    );
    expect(poi.kind).toBe("poi");
    expect(poi.title).toBe("Mount Elbert");
    expect(poi.subtitle).toBe("mountain peak");
    expect(poi.rows).toEqual([
      ["Category", "mountain peak"],
      ["Elevation", "14,439 ft · 4,401 m"],
    ]);
  });
});

describe("createSingleFlight deduplication and cleanup", () => {
  test("joins concurrent calls for the same key, isolates distinct keys, and cleans up on resolve/reject", async () => {
    const sf = createSingleFlight();
    let aRuns = 0;
    let bRuns = 0;
    let resolveA!: (value: string) => void;

    const p1 = sf("wp:1", () => {
      aRuns++;
      return new Promise<string>(resolve => {
        resolveA = resolve;
      });
    });
    const p2 = sf("wp:1", () => {
      aRuns++;
      return Promise.resolve("duplicate");
    });
    const pOther = sf("wp:2", async () => {
      bRuns++;
      return "independent";
    });

    expect(aRuns).toBe(1);
    expect(bRuns).toBe(1);
    expect(await pOther).toBe("independent");

    resolveA("first");
    expect(await Promise.all([p1, p2])).toEqual(["first", "first"]);

    // After completion, a subsequent call for the same key starts fresh.
    const p3 = await sf("wp:1", async () => {
      aRuns++;
      return "second";
    });
    expect(p3).toBe("second");
    expect(aRuns).toBe(2);

    // Rejected promises are also cleared from the in-flight map so retries work.
    await expect(
      sf("wp:err", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const recovered = await sf("wp:err", async () => "recovered");
    expect(recovered).toBe("recovered");
  });
});

describe("waypointMeta category normalization, colors, and labels", () => {
  test("normalizes valid categories and falls back cleanly on unknown or empty input", () => {
    for (const cat of WAYPOINT_CATEGORIES) {
      expect(normalizeWaypointCategory(`  ${cat.id.toUpperCase()} `)).toBe(cat.id);
      expect(categoryColor(cat.id)).toBe(cat.color);
      expect(categoryLabel(cat.id)).toBe(cat.label);
      expect(waypointCategory({ category: cat.id })).toBe(cat.id);
    }

    expect(normalizeWaypointCategory("unknown")).toBe("");
    expect(normalizeWaypointCategory(null)).toBe("");
    expect(normalizeWaypointCategory(undefined)).toBe("");
    expect(categoryColor("unknown")).toBe(DEFAULT_WAYPOINT_COLOR);
    expect(categoryColor(undefined)).toBe(DEFAULT_WAYPOINT_COLOR);
    expect(categoryLabel("unknown")).toBe("");
    expect(waypointCategory({ category: undefined })).toBe("");
  });
});
