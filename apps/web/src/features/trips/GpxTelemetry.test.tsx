import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GpxTelemetry } from "@/lib/gpx";
import { GpxTelemetrySummary } from "./GpxTelemetry";

const TELEMETRY: GpxTelemetry = {
  points: 2,
  distanceKm: 12.5,
  ascentM: 610,
  descentM: 120,
  durationSeconds: 3900,
  minElevationM: 1000,
  maxElevationM: 1650,
  elevationProfile: [
    { distanceKm: 0, elevationM: 1000 },
    { distanceKm: 6.2, elevationM: 1650 },
    { distanceKm: 12.5, elevationM: 1280 },
  ],
};

describe("GpxTelemetrySummary", () => {
  test("shows distance, climb, descent, duration, and an elevation sparkline", () => {
    const html = renderToStaticMarkup(createElement(GpxTelemetrySummary, { telemetry: TELEMETRY, units: "metric" }));
    expect(html).toContain('id="gpx-telemetry"');
    expect(html).toContain("Track telemetry");
    expect(html).toContain("2 pts");
    expect(html).toContain("12.5 km");
    expect(html).toContain("+610 m");
    expect(html).toContain("−120 m");
    expect(html).toContain("1 h 05 min");
    expect(html).toContain('id="gpx-elevation"');
    expect(html).toContain("<path");
    expect(html).toContain("1,650 m");
    expect(html).toContain("1,000 m");
  });

  test("uses the active unit system and omits unavailable elevation and time metrics", () => {
    const html = renderToStaticMarkup(createElement(GpxTelemetrySummary, {
      telemetry: {
        points: 1,
        distanceKm: 3.2,
        ascentM: 0,
        descentM: 0,
        durationSeconds: null,
        minElevationM: null,
        maxElevationM: null,
        elevationProfile: [],
      },
      units: "imperial",
    }));
    expect(html).toContain("1.99 mi");
    expect(html).not.toContain('id="gpx-elevation"');
    expect(html).not.toContain('data-gpx-metric="ascent"');
    expect(html).not.toContain('data-gpx-metric="duration"');
  });
});
