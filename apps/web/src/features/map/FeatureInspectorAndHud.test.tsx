import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LngLat } from "@/lib/api";
import type { FeatureInspection } from "@/lib/inspector";
import { createValueStore } from "@/lib/store";
import { FeatureInspector } from "./FeatureInspector";
import { FieldHud, type RecorderView } from "./FieldHud";

const BASE_RECORDER: RecorderView = {
  recording: false,
  points: 0,
  km: 0,
  name: "Leadville Loop",
  onName: () => {},
  onToggle: () => {},
  onSave: () => {},
  onDiscard: () => {},
  status: { text: "", error: false },
};

describe("FeatureInspector and FieldHud rendering and accessibility", () => {
  test("renders FeatureInspector across land, mvum, contour, and waypoint kinds with unit switching", () => {
    const mvumInspection: FeatureInspection = {
      kind: "mvum",
      title: "Hagerman Pass Rd (FS-105)",
      subtitle: "San Isabel NF MVUM",
      lngLat: [-106.4625, 39.2612],
      agency: { code: "USFS", label: "USFS MVUM", color: "#348a57" },
      seasonBadge: { label: "Seasonal", seasonal: true },
      rows: [
        ["Vehicle class", "High-clearance 4WD"],
        ["Open dates", "06/15-10/15"],
      ],
      accessNote: "Verify current USFS MVUM open dates on site.",
    };

    const mvumHtml = renderToStaticMarkup(
      <FeatureInspector
        inspection={mvumInspection}
        units="imperial"
        onClose={() => {}}
        onRouteTo={() => {}}
        onSaveWaypoint={async () => true}
      />,
    );
    expect(mvumHtml).toContain('id="feature-card"');
    expect(mvumHtml).toContain('role="region"');
    expect(mvumHtml).toContain('aria-label="Map feature inspector"');
    expect(mvumHtml).toContain('data-feature-kind="mvum"');
    expect(mvumHtml).toContain('data-agency-code="USFS"');
    expect(mvumHtml).toContain('id="feature-season-badge"');
    expect(mvumHtml).toContain("Seasonal");
    expect(mvumHtml).toContain("Hagerman Pass Rd (FS-105)");
    expect(mvumHtml).toContain('aria-label="Close feature inspector"');
    expect(mvumHtml).toContain('aria-label="Copy coordinates"');
    expect(mvumHtml).toContain('id="feature-route-to"');
    expect(mvumHtml).toContain('id="feature-save-waypoint"');
    expect(mvumHtml).toContain("Verify current USFS MVUM open dates on site.");

    const contourInspection: FeatureInspection = {
      kind: "contour",
      title: "11,483 ft · 3,500 m",
      subtitle: "USGS 3DEP Index Contour",
      lngLat: [-106.2925, 39.2508],
      elevation: { meters: 3500, feet: 11483, formatted: "11,483 ft · 3,500 m" },
      rows: [["Elevation", "11,483 ft · 3,500 m"]],
    };
    const metricContourHtml = renderToStaticMarkup(
      <FeatureInspector
        inspection={contourInspection}
        units="metric"
        onClose={() => {}}
        onRouteTo={() => {}}
        onSaveWaypoint={async () => true}
      />,
    );
    expect(metricContourHtml).toContain('data-feature-kind="contour"');
    expect(metricContourHtml).toContain('id="feature-contour-badge"');
    // Metric mode flips elevation display order to meters first.
    expect(metricContourHtml).toContain("3,500 m · 11,483 ft");

    const waypointInspection: FeatureInspection = {
      kind: "waypoint",
      title: "Turquoise Lake Camp",
      subtitle: "Rig waypoint",
      lngLat: [-106.374, 39.272],
      rows: [["Notes", "Level site near south boat ramp"]],
    };
    const waypointHtml = renderToStaticMarkup(
      <FeatureInspector
        inspection={waypointInspection}
        units="imperial"
        onClose={() => {}}
        onRouteTo={() => {}}
        onSaveWaypoint={async () => true}
      />,
    );
    expect(waypointHtml).toContain('data-feature-kind="waypoint"');
    expect(waypointHtml).toContain("Turquoise Lake Camp");
    expect(waypointHtml).toContain('id="feature-route-to"');
    // Existing waypoints do not render a duplicate Save Pin button.
    expect(waypointHtml).not.toContain('id="feature-save-waypoint"');
  });

  test("renders FieldHud telemetry coordinates, units segmented control, recording bar, and map key popover", () => {
    const cursorStore = createValueStore<LngLat | null>([-106.2925, 39.2508]);

    const idleHtml = renderToStaticMarkup(
      <FieldHud
        cursorStore={cursorStore}
        fallbackCoords={[-105.0, 39.0]}
        zoom={12.4}
        units="imperial"
        onUnits={() => {}}
        locateStatus={{ text: "", error: false }}
        coverageNotice=""
        recorder={BASE_RECORDER}
        accessVisible={false}
        legendOpen={false}
        onToggleLegend={() => {}}
      />,
    );
    expect(idleHtml).toContain('id="hud-coords"');
    expect(idleHtml).toContain("39.2508");
    expect(idleHtml).toContain("106.2925");
    expect(idleHtml).toContain("z12.4");
    expect(idleHtml).toContain('id="units-toggle"');
    expect(idleHtml).toContain('aria-label="Measurement units"');
    expect(idleHtml).toContain('id="record-track-btn"');
    expect(idleHtml).toContain('data-recording="false"');
    expect(idleHtml).not.toContain('id="access-legend"');
    expect(idleHtml).not.toContain('id="access-legend-card"');
    expect(idleHtml).not.toContain('id="record-save-btn"');

    // Recording active with 0 points disables Save GPX; live tracking silences location status announcements.
    const emptyStore = createValueStore<LngLat | null>(null);
    const activeHtml = renderToStaticMarkup(
      <FieldHud
        cursorStore={emptyStore}
        fallbackCoords={[-106.3, 39.25]}
        zoom={14}
        units="metric"
        onUnits={() => {}}
        locateStatus={{ text: "GPS ±5 m", error: false }}
        tracking={true}
        coverageNotice="Outside high-res NAIP extent"
        recorder={{
          ...BASE_RECORDER,
          recording: true,
          points: 0,
          status: { text: "Recording 0 pts", error: false },
        }}
        accessVisible={true}
        legendOpen={true}
        onToggleLegend={() => {}}
        shifted={true}
      />,
    );
    expect(activeHtml).toContain("39.2500");
    expect(activeHtml).toContain('id="access-legend"');
    expect(activeHtml).toContain('aria-expanded="true"');
    expect(activeHtml).toContain('id="access-legend-card"');
    expect(activeHtml).toContain('aria-label="Close map key"');
    expect(activeHtml).toContain('id="location-status"');
    expect(activeHtml).toContain('aria-live="off"');
    expect(activeHtml).toContain("Outside high-res NAIP extent");
    expect(activeHtml).toContain('data-recording="true"');
    expect(activeHtml).toContain('id="record-track-name"');
    expect(activeHtml).toContain('aria-label="Recorded track name"');
    expect(activeHtml).toContain('id="record-save-btn" type="button" class="btn btn-sm btn-primary" disabled=""');
    expect(activeHtml).toContain('aria-label="Discard recording"');

    // Recording stopped with captured points keeps breadcrumb bar visible and enables Save GPX.
    const capturedHtml = renderToStaticMarkup(
      <FieldHud
        cursorStore={emptyStore}
        fallbackCoords={null}
        zoom={null}
        units="metric"
        onUnits={() => {}}
        locateStatus={{ text: "", error: false }}
        coverageNotice=""
        recorder={{
          ...BASE_RECORDER,
          recording: false,
          points: 18,
          km: 4.2,
          status: { text: "18 pts · 4.2 km", error: false },
        }}
        accessVisible={true}
        legendOpen={false}
        onToggleLegend={() => {}}
      />,
    );
    expect(capturedHtml).toContain(">—<");
    expect(capturedHtml).toContain('id="record-save-btn" type="button" class="btn btn-sm btn-primary">Save GPX');
    expect(capturedHtml).toContain('aria-expanded="false"');
    expect(capturedHtml).not.toContain('id="access-legend-card"');
  });
});
