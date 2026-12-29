import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { Provider as JotaiProvider, createStore } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutePanel } from "@/features/map/Cockpit";
import { RigBackupSection } from "@/features/rig/RigDiagnosticsSection";
import { WaypointCategoryPicker } from "@/features/trips/WaypointParts";
import { api } from "./api";
import {
  bearingDeg, elevationAtKm, elevationClimb, elevationGradeAtKm, formatBearing, formatElevation, haversineKm, pathKm, pointAlongPath,
} from "./geo";
import { createTalusQueryClient } from "./queries";
import {
  categoryColor, categoryLabel, DEFAULT_WAYPOINT_COLOR, normalizeWaypointCategory, waypointCategory,
} from "./waypointMeta";

describe("measure tool geometry", () => {
  test("computes true compass bearings in all four quadrants", () => {
    const origin: [number, number] = [-106.3, 39.2];
    expect(Math.round(bearingDeg(origin, [-106.3, 39.3]))).toBe(0);
    expect(Math.round(bearingDeg(origin, [-106.2, 39.2]))).toBe(90);
    expect(Math.round(bearingDeg(origin, [-106.3, 39.1]))).toBe(180);
    expect(Math.round(bearingDeg(origin, [-106.4, 39.2]))).toBe(270);
    const nz = bearingDeg([168.66, -45.03], [169.14, -44.7]);
    expect(nz).toBeGreaterThan(20);
    expect(nz).toBeLessThan(60);
  });

  test("formats bearings with zero-padded degrees and 16-point compass labels", () => {
    expect(formatBearing(0)).toBe("000° N");
    expect(formatBearing(47)).toBe("047° NE");
    expect(formatBearing(90)).toBe("090° E");
    expect(formatBearing(202.4)).toBe("202° SSW");
    expect(formatBearing(359.7)).toBe("000° N");
    expect(formatBearing(-90)).toBe("270° W");
  });

  test("sums multi-leg distance with pathKm", () => {
    const a: [number, number] = [-106.3, 39.2];
    const b: [number, number] = [-106.2, 39.2];
    const c: [number, number] = [-106.2, 39.3];
    expect(pathKm([a, b, c])).toBeCloseTo(haversineKm(a, b) + haversineKm(b, c), 6);
  });
});

describe("elevation scrub geometry", () => {
  const line: [number, number][] = [[-106.3, 39.2], [-106.2, 39.2], [-106.2, 39.3]];

  test("places the scrub dot along the polyline and clamps to the endpoints", () => {
    const total = pathKm(line);
    expect(pointAlongPath(line, -5)).toEqual(line[0]!);
    expect(pointAlongPath(line, total + 5)).toEqual(line[2]!);
    const firstLeg = haversineKm(line[0]!, line[1]!);
    const atCorner = pointAlongPath(line, firstLeg)!;
    expect(atCorner[0]).toBeCloseTo(-106.2, 4);
    const half = pointAlongPath(line, firstLeg / 2)!;
    expect(half[0]).toBeCloseTo(-106.25, 4);
    expect(half[1]).toBeCloseTo(39.2, 6);
    expect(pointAlongPath([], 1)).toBeNull();
  });

  test("derives ascent, descent, and interpolated elevation from a profile", () => {
    const profile = [
      { distanceKm: 0, elevationM: 3000 },
      { distanceKm: 1, elevationM: 3100 },
      { distanceKm: 2, elevationM: 3050 },
      { distanceKm: 4, elevationM: 3250 },
    ];
    const climb = elevationClimb(profile);
    expect(climb.ascentM).toBe(300);
    expect(climb.descentM).toBe(50);
    expect(elevationClimb(undefined)).toEqual({ ascentM: 0, descentM: 0 });
    expect(elevationAtKm(profile, 0.5)).toBe(3050);
    expect(elevationAtKm(profile, 3)).toBe(3150);
    expect(elevationAtKm(profile, -1)).toBe(3000);
    expect(elevationAtKm(profile, 99)).toBe(3250);
    expect(elevationAtKm([], 1)).toBeNull();
  });

  test("derives grade percent from the active or nearest profile segment", () => {
    const profile = [
      { distanceKm: 0, elevationM: 3000 },
      { distanceKm: 1, elevationM: 3100 },
      { distanceKm: 2, elevationM: 3050 },
      { distanceKm: 4, elevationM: 3250 },
    ];
    expect(elevationGradeAtKm(profile, 0.5)).toBeCloseTo(10, 6);
    expect(elevationGradeAtKm(profile, 1.5)).toBeCloseTo(-5, 6);
    expect(elevationGradeAtKm(profile, 3)).toBeCloseTo(10, 6);
    expect(elevationGradeAtKm(profile, -1)).toBeCloseTo(10, 6);
    expect(elevationGradeAtKm(profile, 99)).toBeCloseTo(10, 6);
    expect(elevationGradeAtKm(profile.slice(0, 1), 1)).toBeNull();
    expect(elevationGradeAtKm([{ distanceKm: 0, elevationM: 1 }, { distanceKm: 0, elevationM: 2 }], 0)).toBeNull();
    expect(elevationGradeAtKm(undefined, 1)).toBeNull();
  });

  test("formats elevation in feet or meters by the selected units", () => {
    expect(formatElevation(3048, "imperial")).toBe("10,000 ft");
    expect(formatElevation(3048, "metric")).toBe("3,048 m");
  });
});

describe("waypoint categories, API contracts, and v0.2.0 navigation UI", () => {
  test("normalizes server category enums and resolves labels and pin colors", () => {
    expect(normalizeWaypointCategory("Camp")).toBe("camp");
    expect(normalizeWaypointCategory("  trailhead ")).toBe("trailhead");
    expect(normalizeWaypointCategory("unknown")).toBe("");
    expect(normalizeWaypointCategory(undefined)).toBe("");
    expect(categoryLabel("water")).toBe("Water");
    expect(categoryLabel("")).toBe("");
    expect(waypointCategory({ category: "fuel" })).toBe("fuel");
    expect(waypointCategory({})).toBe("");
    expect(categoryColor("hazard")).toBe("#ff3b30");
    expect(categoryColor("")).toBe(DEFAULT_WAYPOINT_COLOR);
  });

  test("wires PATCH /api/user/waypoints/{id}, POST /api/operator/backup, and /api/user/export.gpx", async () => {
    expect(api.exportUserGpxURL).toBe("/api/user/export.gpx");
    const calls: { url: string; method: string; auth: string; body: string }[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("Authorization") ?? "",
        body: typeof init?.body === "string" ? init.body : "",
      });
      if (url.startsWith("/api/user/waypoints/")) {
        return new Response(
          JSON.stringify({ id: "wp-1", name: "Camp 1", lat: 39.25, lon: -106.3, notes: "Dry pad", category: "camp", createdAt: "" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ path: "backups/talus-backup-20261215T220000Z.tar.gz", sizeBytes: 4096, sha256: "a".repeat(64) }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const updated = await api.updateWaypoint("wp-1", { notes: "Dry pad", category: "camp" });
      expect(updated.category).toBe("camp");
      const backup = await api.backupRigState(" secret-token ");
      expect(backup.path).toBe("backups/talus-backup-20261215T220000Z.tar.gz");
      expect(calls[0]).toEqual({
        url: "/api/user/waypoints/wp-1",
        method: "PATCH",
        auth: "",
        body: JSON.stringify({ notes: "Dry pad", category: "camp" }),
      });
      expect(calls[1]?.url).toBe("/api/operator/backup");
      expect(calls[1]?.method).toBe("POST");
      expect(calls[1]?.auth).toBe("Bearer secret-token");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("renders multi-stop route controls, ascent/descent summary, category chips, and rig backup card", () => {
    const routeHtml = renderToStaticMarkup(
      <RoutePanel
        costing="overland_4x4"
        onCosting={() => {}}
        units="imperial"
        stops={[
          { id: "s0", text: "-106.29, 39.25" },
          { id: "s1", text: "-106.24, 39.22" },
          { id: "s2", text: "-106.19, 39.20" },
        ]}
        onChangeStop={() => {}}
        onAddStop={() => {}}
        onRemoveStop={() => {}}
        onMoveStop={() => {}}
        pickMode=""
        onPick={() => {}}
        onSubmit={() => {}}
        onSwap={() => {}}
        onClear={() => {}}
        onExportGPX={() => ""}
        onSlice={() => {}}
        busy={false}
        status={{ text: "", error: false }}
        compareOpen={true}
        compareRoutes={[
          {
            costing: "overland_4x4",
            profileNote: "High-clearance 4x4",
            geometry: { type: "LineString", coordinates: [[-106.29, 39.25], [-106.24, 39.22], [-106.19, 39.20]] },
            bounds: [-106.29, 39.20, -106.19, 39.25],
            distanceKm: 14.2,
            durationSeconds: 1860,
            ascentMeters: 610,
            descentMeters: 180,
            maneuvers: null,
            withinMapBounds: true,
            disclaimer: "Check MVUM",
          },
          {
            costing: "auto",
            profileNote: "Standard road routing",
            geometry: { type: "LineString", coordinates: [[-106.29, 39.25], [-106.23, 39.24], [-106.19, 39.20]] },
            bounds: [-106.29, 39.20, -106.19, 39.25],
            distanceKm: 11.4,
            durationSeconds: 960,
            ascentMeters: 320,
            descentMeters: 120,
            maneuvers: null,
            withinMapBounds: true,
            disclaimer: "Check MVUM",
          },
        ]}
        compareBusy={false}
        compareStatus={{ text: "", error: false }}
        compareOverlayCosting={null}
        onToggleCompare={() => {}}
        onToggleCompareOverlay={() => {}}
        onUseComparedRoute={() => {}}
        route={{
          costing: "overland_4x4",
          profileNote: "High-clearance 4x4",
          geometry: { type: "LineString", coordinates: [[-106.29, 39.25], [-106.24, 39.22], [-106.19, 39.20]] },
          bounds: [-106.29, 39.20, -106.19, 39.25],
          distanceKm: 14.2,
          durationSeconds: 1860,
          ascentMeters: 610,
          descentMeters: 180,
          legs: [
            { distanceKm: 6.4, durationSeconds: 840 },
            { distanceKm: 7.8, durationSeconds: 1020 },
          ],
          elevationProfile: [
            { distanceKm: 0, elevationM: 3050 },
            { distanceKm: 7, elevationM: 3660 },
            { distanceKm: 14.2, elevationM: 3480 },
          ],
          maneuvers: [{ instruction: "Continue onto Mosquito Pass Rd", distanceKm: 14.2, durationSeconds: 1860 }],
          withinMapBounds: true,
          disclaimer: "Check MVUM",
        }}
        disclaimer="Check MVUM"
      />,
    );
    expect(routeHtml).toContain('id="route-start"');
    expect(routeHtml).toContain('id="route-stop-1"');
    expect(routeHtml).toContain('id="route-end"');
    expect(routeHtml).toContain('id="route-add-stop"');
    expect(routeHtml).toContain('id="route-ascent"');
    expect(routeHtml).toContain("2,001 ft");
    expect(routeHtml).toContain('id="route-legs"');
    expect(routeHtml).toContain("Leg 1");
    expect(routeHtml).toContain("Leg 2");
    expect(routeHtml).toContain('id="route-compare-toggle"');
    expect(routeHtml).toContain('id="route-compare"');
    expect(routeHtml).toContain('data-compare-costing="auto"');
    expect(routeHtml).toContain('data-compare-costing="overland_4x4"');
    expect(routeHtml).toContain("Fastest");
    expect(routeHtml).toContain("−15 min");
    expect(routeHtml).toContain("−1.74 mi");
    expect(routeHtml).toContain("Preview");
    expect(routeHtml).toContain(">Use<");

    const client = createTalusQueryClient();
    const store = createStore();
    const rigHtml = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>
          <WaypointCategoryPicker value="camp" onChange={() => {}} />
          <RigBackupSection />
        </JotaiProvider>
      </QueryClientProvider>,
    );
    expect(rigHtml).toContain('data-waypoint-category="camp"');
    expect(rigHtml).toContain('data-waypoint-category="pass"');
    expect(rigHtml).toContain('id="rig-backup-btn"');
  });
});
