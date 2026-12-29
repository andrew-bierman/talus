import { describe, expect, test } from "bun:test";
import type { Waypoint } from "@/lib/api";
import {
  filterWaypoints,
  waypointCategoryCounts,
  waypointCategoryFilterLabel,
  waypointFilterActive,
  waypointFilterSummary,
} from "./waypointFilter";

const waypoints: Waypoint[] = [
  { id: "a", name: "Turquoise Lake Camp", lat: 39.25, lon: -106.35, notes: "Water pump nearby", category: "camp", createdAt: "2026-01-01T00:00:00Z" },
  { id: "b", name: "Halfmoon Trailhead", lat: 39.19, lon: -106.38, notes: "", category: "trailhead", createdAt: "2026-01-01T00:00:00Z" },
  { id: "c", name: "Mosquito Pass Saddle", lat: 39.28, lon: -106.18, notes: "Snow late season", category: "pass", createdAt: "2026-01-01T00:00:00Z" },
  { id: "d", name: "Creek Crossing", lat: 39.21, lon: -106.31, notes: "Water high in June", category: "", createdAt: "2026-01-01T00:00:00Z" },
];

describe("waypoint filtering", () => {
  test("combines the text query and category filter for list and map markers", () => {
    expect(filterWaypoints(waypoints, "water", "all").map(wp => wp.id)).toEqual(["a", "d"]);
    expect(filterWaypoints(waypoints, "", "camp").map(wp => wp.id)).toEqual(["a"]);
    expect(filterWaypoints(waypoints, "water", "camp").map(wp => wp.id)).toEqual(["a"]);
    expect(filterWaypoints(waypoints, "", "uncategorized").map(wp => wp.id)).toEqual(["d"]);
    expect(filterWaypoints(waypoints, "39.28", "all").map(wp => wp.id)).toEqual(["c"]);
    expect(filterWaypoints(waypoints, "TRAILHEAD", "all").map(wp => wp.id)).toEqual(["b"]);
  });

  test("counts every category and detects an active filter", () => {
    expect(waypointCategoryCounts(waypoints)).toEqual({
      all: 4,
      uncategorized: 1,
      camp: 1,
      trailhead: 1,
      water: 0,
      hazard: 0,
      fuel: 0,
      pass: 1,
    });
    expect(waypointFilterActive("", "all")).toBe(false);
    expect(waypointFilterActive("  ", "all")).toBe(false);
    expect(waypointFilterActive("camp", "all")).toBe(true);
    expect(waypointFilterActive("", "camp")).toBe(true);
  });

  test("labels category chips and summarizes visible pins", () => {
    expect(waypointCategoryFilterLabel("all")).toBe("All");
    expect(waypointCategoryFilterLabel("uncategorized")).toBe("Pins");
    expect(waypointCategoryFilterLabel("trailhead")).toBe("Trailhead");
    expect(waypointFilterSummary(4, 4)).toBe("4 pins");
    expect(waypointFilterSummary(1, 1)).toBe("1 pin");
    expect(waypointFilterSummary(4, 2)).toBe("Showing 2 of 4 pins");
    expect(waypointFilterSummary(0, 0)).toBe("0 pins");
  });
});
