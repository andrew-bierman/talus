import { describe, expect, test } from "bun:test";
import type { Costing, RouteResponse } from "@/lib/api";
import {
  compareRouteEntries,
  formatClimbDelta,
  formatDistanceDelta,
  formatDurationDelta,
  requestRouteComparison,
  routeClimb,
  routeCostingLabel,
  routeStats,
} from "./routeCompare";

function route(costing: Costing, patch: Partial<RouteResponse> = {}): RouteResponse {
  return {
    costing,
    profileNote: `${costing} profile`,
    geometry: { type: "LineString", coordinates: [[-106.3, 39.2], [-106.2, 39.2]] },
    bounds: [-106.3, 39.2, -106.2, 39.2],
    distanceKm: 10,
    durationSeconds: 600,
    ascentMeters: 100,
    descentMeters: 100,
    elevationProfile: [{ distanceKm: 0, elevationM: 3000 }, { distanceKm: 10, elevationM: 3100 }],
    maneuvers: null,
    withinMapBounds: true,
    disclaimer: "Check MVUM",
    ...patch,
  };
}

describe("route comparison statistics", () => {
  test("derives ascent and descent from the elevation profile when totals are absent", () => {
    const fallback = route("pedestrian", {
      ascentMeters: undefined,
      descentMeters: undefined,
      elevationProfile: [
        { distanceKm: 0, elevationM: 3000 },
        { distanceKm: 2, elevationM: 3150 },
        { distanceKm: 5, elevationM: 3050 },
      ],
    });
    expect(routeClimb(fallback)).toEqual({ ascentM: 150, descentM: 100, visible: true });
    expect(routeStats(fallback)).toEqual({
      distanceKm: 10,
      durationSeconds: 600,
      ascentM: 150,
      descentM: 100,
      climbVisible: true,
    });
    const flat = route("auto", { ascentMeters: 0, descentMeters: 0, elevationProfile: undefined });
    expect(routeClimb(flat)).toEqual({ ascentM: 0, descentM: 0, visible: false });
  });

  test("ranks profiles with badges and deltas relative to the active route", () => {
    const road = route("auto", { distanceKm: 10, durationSeconds: 900, ascentMeters: 100 });
    const trail = route("overland_4x4", { distanceKm: 14.2, durationSeconds: 1860, ascentMeters: 610 });
    const hike = route("pedestrian", { distanceKm: 11, durationSeconds: 3600, ascentMeters: 100 });
    const entries = compareRouteEntries([trail, hike, road], "overland_4x4");

    expect(entries.map(entry => entry.costing)).toEqual(["auto", "overland_4x4", "pedestrian"]);
    expect(entries[0]!.label).toBe("Road");
    expect(entries[0]!.active).toBe(false);
    expect(entries[0]!.badges).toEqual(["fastest", "shortest", "least-climb"]);
    expect(entries[0]!.deltas.distanceKm).toBeCloseTo(-4.2, 6);
    expect(entries[0]!.deltas.durationSeconds).toBe(-960);
    expect(entries[0]!.deltas.ascentM).toBe(-510);
    expect(entries[0]!.deltas.descentM).toBe(0);
    expect(entries[1]!.label).toBe("4×4");
    expect(entries[1]!.active).toBe(true);
    expect(entries[1]!.badges).toEqual([]);
    expect(entries[1]!.deltas).toEqual({ distanceKm: 0, durationSeconds: 0, ascentM: 0, descentM: 0 });
    expect(entries[2]!.badges).toEqual(["least-climb"]);
    expect(entries[2]!.deltas.durationSeconds).toBe(1740);
  });

  test("falls back to the fastest route as the delta baseline when the active profile is absent", () => {
    const road = route("auto", { durationSeconds: 700, distanceKm: 9, ascentMeters: 20 });
    const bike = route("bicycle", { durationSeconds: 2400, distanceKm: 12, ascentMeters: 300 });
    const entries = compareRouteEntries([bike, road], "pedestrian");
    expect(entries.map(entry => entry.costing)).toEqual(["auto", "bicycle"]);
    expect(entries[0]!.deltas.durationSeconds).toBe(0);
    expect(entries[1]!.deltas.durationSeconds).toBe(1700);
    expect(entries.every(entry => !entry.active)).toBe(true);
    expect(compareRouteEntries([], "auto")).toEqual([]);
    expect(routeCostingLabel("truck")).toBe("Rig");
  });

  test("keeps only the first response for a duplicate costing", () => {
    const first = route("auto", { durationSeconds: 600 });
    const duplicate = route("auto", { durationSeconds: 999 });
    const entries = compareRouteEntries([first, duplicate], "auto");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stats.durationSeconds).toBe(600);
  });

  test("formats readable deltas in both unit systems", () => {
    expect(formatDurationDelta(0)).toBe("same time");
    expect(formatDurationDelta(45 * 60)).toBe("+45 min");
    expect(formatDurationDelta(-90 * 60)).toBe("−1 h 30 min");
    expect(formatDurationDelta(3660)).toBe("+1 h 01 min");
    expect(formatDistanceDelta(0.01, "metric")).toBe("same distance");
    expect(formatDistanceDelta(-2.5, "metric")).toBe("−2.50 km");
    expect(formatDistanceDelta(12, "imperial")).toBe("+7.46 mi");
    expect(formatClimbDelta(1, "metric")).toBe("same climb");
    expect(formatClimbDelta(-300, "metric")).toBe("−300 m");
    expect(formatClimbDelta(304.8, "imperial")).toBe("+1,000 ft");
  });
});

describe("route profile comparison requests", () => {
  test("reuses the active route, requests every other profile, and reports per-profile failures", async () => {
    const active = route("overland_4x4");
    const calls: { costing: Costing; waypoints: { longitude: number; latitude: number; name: string }[] }[] = [];
    const waypoints = [
      { longitude: -106.3, latitude: 39.2, name: "Start" },
      { longitude: -106.2, latitude: 39.2, name: "Destination" },
    ];
    const outcome = await requestRouteComparison({
      activeRoute: active,
      waypoints,
      request: async body => {
        calls.push(body);
        if (body.costing === "truck") throw new Error("Rig profile unavailable.");
        if (body.costing === "bicycle") throw "boom";
        return route(body.costing, { distanceKm: body.costing === "auto" ? 8 : 12 });
      },
    });

    expect(calls.map(call => call.costing)).toEqual(["auto", "truck", "bicycle", "pedestrian"]);
    expect(calls.every(call => call.waypoints === waypoints)).toBe(true);
    expect(outcome.routes.map(item => item.costing)).toEqual(["auto", "overland_4x4", "pedestrian"]);
    expect(outcome.routes.find(item => item.costing === "overland_4x4")).toBe(active);
    expect(outcome.failures).toEqual([
      { costing: "truck", label: "Rig", message: "Rig profile unavailable." },
      { costing: "bicycle", label: "Bike", message: "Profile unavailable." },
    ]);
  });

  test("requests all profiles when no active route is supplied", async () => {
    const costings: Costing[] = [];
    const outcome = await requestRouteComparison({
      activeRoute: null,
      waypoints: [{ longitude: 0, latitude: 0, name: "Start" }],
      request: async body => {
        costings.push(body.costing);
        return route(body.costing);
      },
    });
    expect(costings).toEqual(["auto", "overland_4x4", "truck", "bicycle", "pedestrian"]);
    expect(outcome.failures).toEqual([]);
    expect(outcome.routes).toHaveLength(5);
  });
});
