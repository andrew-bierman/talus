// Pure MapLibre style builders for the field explorer. Everything here returns
// plain style JSON so it can be unit-tested without a WebGL context.
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, SourceSpecification } from "maplibre-gl";
import type { LibraryEntry } from "./api";

export type Theme = "day" | "night";

export interface Palette {
  ground: string;
  earth: string;
  landuse: string;
  landcover: string;
  water: string;
  buildings: string;
  roads: string;
  roadCasing: string;
  highway: string;
  majorRoad: string;
  minorRoad: string;
  pathRoad: string;
  boundaries: string;
  pois: string;
  labelPrimary: string;
  labelRoad: string;
  labelWater: string;
  labelContour: string;
  labelHalo: string;
  mvumCasing: string;
  contourLine: string;
  contourIndex: string;
  fallbackFill: string;
  fallbackLine: string;
  fallbackCircle: string;
}

export const PALETTES: Record<Theme, Palette> = {
  day: {
    ground: "#f1f3f6",
    earth: "#f1f3f6",
    landuse: "#e6ecf0",
    landcover: "#dfe9e3",
    water: "#8ec0de",
    buildings: "#dce1e7",
    roads: "#7c8798",
    roadCasing: "#ffffff",
    highway: "#d97706",
    majorRoad: "#64748b",
    minorRoad: "#8b96a5",
    pathRoad: "#6b7280",
    boundaries: "#8792a2",
    pois: "#334155",
    labelPrimary: "#0f172a",
    labelRoad: "#334155",
    labelWater: "#1d5a80",
    labelContour: "#645749",
    labelHalo: "#ffffff",
    mvumCasing: "#ffffff",
    contourLine: "#8c7f70",
    contourIndex: "#6b5d4d",
    fallbackFill: "#e4e9ee",
    fallbackLine: "#64748b",
    fallbackCircle: "#334155",
  },
  night: {
    ground: "#0b0d10",
    earth: "#0f1318",
    landuse: "#131820",
    landcover: "#141c21",
    water: "#12283a",
    buildings: "#19202a",
    roads: "#64748b",
    roadCasing: "#080a0d",
    highway: "#d97706",
    majorRoad: "#7c8ba1",
    minorRoad: "#526071",
    pathRoad: "#525b66",
    boundaries: "#475569",
    pois: "#94a3b8",
    labelPrimary: "#e2e8f0",
    labelRoad: "#cbd5e1",
    labelWater: "#7cb6d6",
    labelContour: "#a39887",
    labelHalo: "#0b0d10",
    mvumCasing: "#0b0d10",
    contourLine: "#786e60",
    contourIndex: "#9e907d",
    fallbackFill: "#141920",
    fallbackLine: "#64748b",
    fallbackCircle: "#94a3b8",
  },
};

export const AGENCY_COLORS = {
  blm: "#d49a2a",
  usfs: "#2d7d4c",
  nps: "#75589c",
  state: "#3273a8",
  wildlife: "#2f807d",
  private: "#8f887b",
} as const;

export const MVUM_COLORS = { yearlong: "#b8331d", seasonal: "#d96b12" } as const;

export const GLYPH_STACKS = { regular: "Noto Sans Regular", medium: "Noto Sans Medium" } as const;

// MapLibre substitutes the literal {fontstack} and {range} tokens itself. Never
// pass this through new URL(), which percent-encodes the braces.
export const glyphTemplateURL = (origin: string) => `${origin}/vendor/glyphs/{fontstack}/{range}.pbf`;

const expr = (value: unknown) => value as ExpressionSpecification;
const filter = (value: unknown) => value as FilterSpecification;
const kind = expr(["to-string", ["coalesce", ["get", "kind"], ""]]);

export interface Glyphs {
  regular: string;
  medium: string;
}

export interface BasemapLayerMeta {
  id: string;
  name: string;
  kind: "fill" | "line" | "circle" | "symbol" | "raster";
  role?: "road-casing" | "road-hierarchy" | "water-label" | "road-label" | "poi-label" | "place-label";
}

export interface BasemapStyle {
  underlay: LayerSpecification[];
  overlay: LayerSpecification[];
  labels: LayerSpecification[];
  meta: BasemapLayerMeta[];
}

const PALETTE_KEYS = new Set(["earth", "landuse", "landcover", "water", "buildings", "roads", "boundaries", "pois"]);
const BASEMAP_ORDER = ["earth", "landuse", "landcover", "water", "buildings", "transportation", "roads", "boundaries", "pois"];

export function vectorColor(name: string, layerKind: "fill" | "line" | "circle", theme: Theme): string {
  const palette = PALETTES[theme];
  if (PALETTE_KEYS.has(name)) return palette[name as keyof Palette];
  if (name === "transportation") return palette.roads;
  return layerKind === "fill" ? palette.fallbackFill : layerKind === "line" ? palette.fallbackLine : palette.fallbackCircle;
}

export function roadColor(theme: Theme): ExpressionSpecification {
  const p = PALETTES[theme];
  return expr([
    "match", kind,
    "highway", p.highway,
    "major_road", p.majorRoad,
    "medium_road", p.minorRoad,
    "minor_road", p.minorRoad,
    "path", p.pathRoad,
    "track", p.pathRoad,
    p.roads,
  ]);
}

// Protomaps-style vector basemap with cased road hierarchy and optional SDF labels.
export function basemapLayers(vectorLayerIDs: string[], theme: Theme, visible: boolean, opacity: number, glyphs: Glyphs | null): BasemapStyle {
  const names = new Set(vectorLayerIDs);
  const ordered = [...BASEMAP_ORDER.filter(n => names.has(n)), ...[...names].filter(n => !BASEMAP_ORDER.includes(n))];
  const visibility = visible ? "visible" : "none";
  const p = PALETTES[theme];
  const style: BasemapStyle = { underlay: [], overlay: [], labels: [], meta: [] };

  for (const name of ordered) {
    const id = `${name}-fill`;
    const layer = {
      id, type: "fill", source: "archive", "source-layer": name, layout: { visibility },
      filter: filter(["==", ["geometry-type"], "Polygon"]),
      paint: { "fill-color": vectorColor(name, "fill", theme), "fill-opacity": opacity },
    } as LayerSpecification;
    (name === "buildings" ? style.overlay : style.underlay).push(layer);
    style.meta.push({ id, name, kind: "fill" });
  }

  for (const name of ordered) {
    const lineFilter = filter(["==", ["geometry-type"], "LineString"]);
    if (name === "roads" || name === "transportation") {
      const width = (low: number[], high: number[], z: [number, number]) => expr([
        "interpolate", ["linear"], ["zoom"],
        z[0], ["match", kind, "highway", low[0], "major_road", low[1], "path", low[2], "track", low[3], low[4]],
        z[1], ["match", kind, "highway", high[0], "major_road", high[1], "path", high[2], "track", high[3], high[4]],
      ]);
      style.overlay.push({
        id: `${name}-casing`, type: "line", source: "archive", "source-layer": name, minzoom: 10,
        layout: { visibility }, filter: lineFilter,
        paint: { "line-color": p.roadCasing, "line-opacity": 0.78 * opacity, "line-width": width([3.2, 2.4, 1.6, 1.6, 1.8], [6.2, 4.8, 2.6, 2.8, 3.4], [10, 14]) },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-casing`, name, kind: "line", role: "road-casing" });
      style.overlay.push({
        id: `${name}-line`, type: "line", source: "archive", "source-layer": name,
        layout: { visibility }, filter: lineFilter,
        paint: { "line-color": roadColor(theme), "line-opacity": opacity, "line-width": width([1.7, 1.3, 1.0, 1.1, 0.9], [3.8, 2.8, 1.3, 1.4, 1.9], [9, 14]) },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-line`, name, kind: "line", role: "road-hierarchy" });
    } else {
      style.overlay.push({
        id: `${name}-line`, type: "line", source: "archive", "source-layer": name,
        layout: { visibility }, filter: lineFilter,
        paint: { "line-color": vectorColor(name, "line", theme), "line-opacity": opacity, "line-width": name === "boundaries" ? 1.1 : 1.3 },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-line`, name, kind: "line" });
    }
  }

  for (const name of ordered) {
    const id = `${name}-circle`;
    style.overlay.push({
      id, type: "circle", source: "archive", "source-layer": name, layout: { visibility },
      filter: filter(["==", ["geometry-type"], "Point"]),
      paint: { "circle-color": vectorColor(name, "circle", theme), "circle-opacity": opacity, "circle-radius": 2.4 },
    } as LayerSpecification);
    style.meta.push({ id, name, kind: "circle" });
  }

  if (glyphs) {
    const labelPaint = (color: string, halo: number) => ({
      "text-color": color, "text-halo-color": p.labelHalo, "text-halo-width": halo, "text-opacity": opacity,
    });
    if (names.has("water")) {
      style.labels.push({
        id: "water-label", type: "symbol", source: "archive", "source-layer": "water", filter: filter(["has", "name"]),
        layout: { visibility, "text-field": expr(["coalesce", ["get", "name:en"], ["get", "name"]]), "text-font": [glyphs.regular], "text-size": 11, "text-max-width": 8 },
        paint: labelPaint(p.labelWater, 1.4),
      } as LayerSpecification);
      style.meta.push({ id: "water-label", name: "water", kind: "symbol", role: "water-label" });
    }
    const roadLayer = names.has("roads") ? "roads" : names.has("transportation") ? "transportation" : "";
    if (roadLayer) {
      style.labels.push({
        id: "roads-label", type: "symbol", source: "archive", "source-layer": roadLayer, minzoom: 11,
        filter: filter(["any", ["has", "name"], ["has", "ref"]]),
        layout: {
          visibility, "symbol-placement": "line", "symbol-spacing": 300,
          "text-field": expr(["coalesce", ["get", "name"], ["get", "ref"]]), "text-font": [glyphs.regular],
          "text-size": expr(["interpolate", ["linear"], ["zoom"], 11, 10, 14, 12]),
        },
        paint: labelPaint(p.labelRoad, 1.5),
      } as LayerSpecification);
      style.meta.push({ id: "roads-label", name: roadLayer, kind: "symbol", role: "road-label" });
    }
    if (names.has("pois")) {
      style.labels.push({
        id: "pois-label", type: "symbol", source: "archive", "source-layer": "pois", minzoom: 11, filter: filter(["has", "name"]),
        layout: {
          visibility,
          "text-field": expr(["case", ["has", "elevation"],
            ["concat", ["to-string", ["get", "name"]], "\n", ["to-string", ["round", ["to-number", ["get", "elevation"]]]], " m"],
            ["to-string", ["get", "name"]]]),
          "text-font": [glyphs.regular], "text-size": 10.5, "text-offset": [0, 0.75], "text-anchor": "top",
        },
        paint: labelPaint(p.labelPrimary, 1.4),
      } as LayerSpecification);
      style.meta.push({ id: "pois-label", name: "pois", kind: "symbol", role: "poi-label" });
    }
    const placeLayer = names.has("places") ? "places" : names.has("place") ? "place" : "";
    if (placeLayer) {
      style.labels.push({
        id: "places-label", type: "symbol", source: "archive", "source-layer": placeLayer, filter: filter(["has", "name"]),
        layout: {
          visibility, "text-field": expr(["coalesce", ["get", "name:en"], ["get", "name"]]), "text-font": [glyphs.medium],
          "text-size": expr(["interpolate", ["linear"], ["zoom"], 8, 11.5, 13, 15]), "text-max-width": 9,
        },
        paint: labelPaint(p.labelPrimary, 1.8),
      } as LayerSpecification);
      style.meta.push({ id: "places-label", name: placeLayer, kind: "symbol", role: "place-label" });
    }
  }
  return style;
}

// Re-colors an already-mounted basemap layer for a theme change.
export function basemapPaint(meta: BasemapLayerMeta, theme: Theme): Record<string, unknown> {
  const p = PALETTES[theme];
  if (meta.kind === "raster") return {};
  if (meta.role === "road-casing") return { "line-color": p.roadCasing };
  if (meta.role === "road-hierarchy") return { "line-color": roadColor(theme) };
  if (meta.kind === "symbol") {
    const color = meta.role === "water-label" ? p.labelWater : meta.role === "road-label" ? p.labelRoad : p.labelPrimary;
    return { "text-color": color, "text-halo-color": p.labelHalo };
  }
  return { [`${meta.kind}-color`]: vectorColor(meta.name, meta.kind, theme) };
}

// Surface-management agency from BLM SMA, PAD-US or Tippecanoe vector attributes.
const agency = expr(["upcase", ["to-string", ["coalesce",
  ["get", "adm_manage"], ["get", "adm_code"], ["get", "LAND_MNGR"], ["get", "AGENCY"], ["get", "ADMIN_UNIT_NAME"], ["get", "agbur"], "",
]]]);
const isPrivate = ["any", ["==", agency, "PRI"], ["==", agency, "PVT"], ["in", "PRIVATE", agency]];

export function agencyColor(): ExpressionSpecification {
  return expr([
    "case",
    ["in", "BLM", agency], AGENCY_COLORS.blm,
    ["any", ["in", "USFS", agency], ["==", agency, "FS"], ["in", "FOREST", agency]], AGENCY_COLORS.usfs,
    ["any", ["in", "NPS", agency], ["in", "PARK", agency]], AGENCY_COLORS.nps,
    ["any", ["==", agency, "STA"], ["in", "STATE", agency], ["==", agency, "SLB"], ["==", agency, "LOCAL"]], AGENCY_COLORS.state,
    ["any", ["in", "USFW", agency], ["in", "FWS", agency], ["==", agency, "BOR"], ["in", "USBR", agency]], AGENCY_COLORS.wildlife,
    isPrivate, AGENCY_COLORS.private,
    AGENCY_COLORS.blm,
  ]);
}

export const agencyFillOpacity = (scale: number) => expr(["case", isPrivate, 0.04 * scale, 0.22 * scale]);

const seasonalText = expr(["downcase", ["to-string", ["coalesce", ["get", "seasonal"], ["get", "SEASONAL"], ["get", "mvum_symbol_name"], ""]]]);
export const MVUM_SEASONAL_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], ["in", "seasonal", seasonalText]]);
export const MVUM_YEARLONG_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], ["!", ["in", "seasonal", seasonalText]]]);

const contourElevation = expr(["to-number", ["coalesce", ["get", "ele"], ["get", "elev_m"], ["get", "ELEV"], ["get", "elevation"], ["get", "CONTOUR"], 0]]);
const isIndexContour = expr(["any",
  ["==", ["get", "index"], 1], ["==", ["get", "index"], true], ["==", ["get", "INDEX"], 1],
  ["all", [">", contourElevation, 0], ["==", ["%", contourElevation, 100], 0]],
]);

export interface OverlaySource {
  entry: LibraryEntry;
  visible: boolean;
  opacity: number;
  // Vector PMTiles overlays need the archive URL and their first vector layer.
  pmtilesURL?: string;
  sourceLayer?: string;
}

export interface OverlayStyle {
  source: SourceSpecification;
  layers: LayerSpecification[];
  // Contour layers draw beneath land and access layers.
  contours: boolean;
}

export const FALLBACK_OVERLAY_COLORS = ["#26704e", "#6252a8", "#27638d", "#8d5b27"];

export function overlaySwatch(entry: LibraryEntry, index: number): string {
  if (entry.role === "land-management") return AGENCY_COLORS.blm;
  if (entry.role === "mvum") return MVUM_COLORS.yearlong;
  if (entry.role === "contours") return "#7a5c38";
  return FALLBACK_OVERLAY_COLORS[index % FALLBACK_OVERLAY_COLORS.length]!;
}

export const overlaySourceID = (entry: LibraryEntry) => `overlay-${entry.id}`;

export function overlayStyle(overlay: OverlaySource, index: number, theme: Theme, glyphs: Glyphs | null): OverlayStyle | null {
  const { entry } = overlay;
  const vector = entry.format !== "geojson";
  if (vector && !overlay.pmtilesURL) return null;
  const source: SourceSpecification = vector
    ? { type: "vector", url: overlay.pmtilesURL! }
    : { type: "geojson", data: `/archives/${entry.id}` };
  const id = overlaySourceID(entry);
  const sourceLayer = vector ? { "source-layer": overlay.sourceLayer || entry.role || "default" } : {};
  const layout = { visibility: overlay.visible ? "visible" : "none" };
  const scale = overlay.opacity;
  const p = PALETTES[theme];
  const base = { source: id, ...sourceLayer };
  const layers: Record<string, unknown>[] = [];

  if (entry.role === "land-management") {
    layers.push(
      { ...base, id: `${id}-fill`, type: "fill", layout, filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": agencyColor(), "fill-opacity": agencyFillOpacity(scale) } },
      { ...base, id: `${id}-line`, type: "line", layout, filter: ["in", ["geometry-type"], ["literal", ["Polygon", "LineString"]]],
        paint: { "line-color": agencyColor(), "line-opacity": 0.75 * scale, "line-width": 1.25 } },
    );
  } else if (entry.role === "mvum") {
    layers.push(
      { ...base, id: `${id}-casing`, type: "line", layout, filter: ["==", ["geometry-type"], "LineString"],
        paint: { "line-color": p.mvumCasing, "line-opacity": 0.72 * scale, "line-width": 5 } },
      { ...base, id: `${id}-line`, type: "line", layout, filter: MVUM_YEARLONG_FILTER,
        paint: { "line-color": MVUM_COLORS.yearlong, "line-opacity": scale, "line-width": 3.1 } },
      { ...base, id: `${id}-seasonal`, type: "line", layout, filter: MVUM_SEASONAL_FILTER,
        paint: { "line-color": MVUM_COLORS.seasonal, "line-opacity": scale, "line-width": 3, "line-dasharray": [2.3, 1.2] } },
    );
  } else if (entry.role === "contours") {
    layers.push(
      { ...base, id: `${id}-line`, type: "line", layout, filter: ["all", ["==", ["geometry-type"], "LineString"], ["!", isIndexContour]],
        paint: { "line-color": p.contourLine, "line-opacity": 0.45 * scale, "line-width": 0.9 } },
      { ...base, id: `${id}-index`, type: "line", layout, filter: ["all", ["==", ["geometry-type"], "LineString"], isIndexContour],
        paint: { "line-color": p.contourIndex, "line-opacity": 0.8 * scale, "line-width": 1.65 } },
    );
    if (glyphs) {
      layers.push({
        ...base, id: `${id}-label`, type: "symbol", minzoom: 12,
        filter: ["all", ["==", ["geometry-type"], "LineString"], isIndexContour, [">", contourElevation, 0]],
        layout: { ...layout, "symbol-placement": "line", "symbol-spacing": 340,
          "text-field": ["coalesce", ["get", "label"], ["concat", ["to-string", ["round", contourElevation]], " m"]],
          "text-font": [glyphs.regular], "text-size": 9.5 },
        paint: { "text-color": p.labelContour, "text-halo-color": p.labelHalo, "text-halo-width": 1.3, "text-opacity": scale },
      });
    }
  } else {
    const color = overlaySwatch(entry, index);
    for (const [type, geometry, paint] of [
      ["fill", "Polygon", { "fill-color": color, "fill-opacity": 0.16 * scale }],
      ["line", "LineString", { "line-color": color, "line-opacity": scale, "line-width": 2.2 }],
      ["circle", "Point", { "circle-color": color, "circle-opacity": scale, "circle-radius": 4 }],
    ] as const) {
      layers.push({ ...base, id: `${id}-${type}`, type, layout, paint, filter: ["==", ["geometry-type"], geometry] });
    }
  }
  return { source, layers: layers as LayerSpecification[], contours: entry.role === "contours" };
}

// Paint updates for an overlay opacity change, keyed by layer ID.
export function overlayOpacityPaint(entry: LibraryEntry, scale: number): Record<string, Record<string, unknown>> {
  const id = overlaySourceID(entry);
  switch (entry.role) {
    case "land-management":
      return { [`${id}-fill`]: { "fill-opacity": agencyFillOpacity(scale) }, [`${id}-line`]: { "line-opacity": 0.75 * scale } };
    case "mvum":
      return {
        [`${id}-casing`]: { "line-opacity": 0.72 * scale },
        [`${id}-line`]: { "line-opacity": scale },
        [`${id}-seasonal`]: { "line-opacity": scale },
      };
    case "contours":
      return {
        [`${id}-line`]: { "line-opacity": 0.45 * scale },
        [`${id}-index`]: { "line-opacity": 0.8 * scale },
        [`${id}-label`]: { "text-opacity": scale },
      };
    default:
      return {
        [`${id}-fill`]: { "fill-opacity": 0.16 * scale },
        [`${id}-line`]: { "line-opacity": scale },
        [`${id}-circle`]: { "circle-opacity": scale },
      };
  }
}

export function overlayThemePaint(entry: LibraryEntry, theme: Theme): Record<string, Record<string, unknown>> {
  const p = PALETTES[theme];
  const id = overlaySourceID(entry);
  if (entry.role === "mvum") return { [`${id}-casing`]: { "line-color": p.mvumCasing } };
  if (entry.role === "contours") {
    return {
      [`${id}-line`]: { "line-color": p.contourLine },
      [`${id}-index`]: { "line-color": p.contourIndex },
      [`${id}-label`]: { "text-color": p.labelContour, "text-halo-color": p.labelHalo },
    };
  }
  return {};
}

export const rasterLayerID = (entry: LibraryEntry) => `raster-${entry.id}-layer`;

export type FieldSourceID =
  | "field-preview" | "field-bbox" | "field-route" | "field-route-stops" | "field-gpx" | "field-recorded"
  | "field-waypoints" | "field-search" | "field-inspect" | "field-location";

export const FIELD_SOURCES: FieldSourceID[] = [
  "field-preview", "field-bbox", "field-route", "field-route-stops", "field-gpx", "field-recorded",
  "field-waypoints", "field-search", "field-inspect", "field-location",
];

export function fieldLayers(): LayerSpecification[] {
  const halo = "#ffffff";
  return [
    { id: "preview-box-fill", source: "field-preview", type: "fill", paint: { "fill-color": "#2563eb", "fill-opacity": 0.08 } },
    { id: "preview-box-outline", source: "field-preview", type: "line", paint: { "line-color": "#2563eb", "line-width": 2, "line-dasharray": [3, 1.8] } },
    { id: "bbox-draw-fill", source: "field-bbox", type: "fill", filter: filter(["==", ["geometry-type"], "Polygon"]),
      paint: { "fill-color": "#2563eb", "fill-opacity": 0.12 } },
    { id: "bbox-draw-outline", source: "field-bbox", type: "line", filter: filter(["==", ["geometry-type"], "Polygon"]),
      paint: { "line-color": "#2563eb", "line-width": 2.2, "line-dasharray": [2.4, 1.4] } },
    { id: "bbox-draw-corners", source: "field-bbox", type: "circle", filter: filter(["==", ["geometry-type"], "Point"]),
      paint: { "circle-radius": 4, "circle-color": "#2563eb", "circle-stroke-width": 2, "circle-stroke-color": halo } },
    { id: "route-outline", source: "field-route", type: "line", paint: { "line-width": 7.5, "line-color": halo } },
    { id: "route-line", source: "field-route", type: "line", paint: { "line-width": 4.2, "line-color": "#2563eb" } },
    { id: "route-stops", source: "field-route-stops", type: "circle", paint: {
      "circle-radius": 6, "circle-color": expr(["match", ["get", "stop"], "start", "#16a34a", "#dc2626"]),
      "circle-stroke-width": 2.5, "circle-stroke-color": halo } },
    { id: "gpx-outline", source: "field-gpx", type: "line", paint: { "line-width": 6.5, "line-color": halo } },
    { id: "gpx-line", source: "field-gpx", type: "line", paint: { "line-width": 3.8, "line-color": "#7c3aed" } },
    { id: "gpx-point", source: "field-gpx", type: "circle", paint: {
      "circle-radius": 5.5, "circle-color": "#7c3aed", "circle-stroke-width": 2, "circle-stroke-color": halo } },
    { id: "recorded-outline", source: "field-recorded", type: "line", paint: { "line-width": 6.5, "line-color": halo } },
    { id: "recorded-line", source: "field-recorded", type: "line", paint: { "line-width": 3.8, "line-color": "#0284c7" } },
    { id: "recorded-point", source: "field-recorded", type: "circle", paint: {
      "circle-radius": 4.5, "circle-color": "#0284c7", "circle-stroke-width": 1.8, "circle-stroke-color": halo } },
    { id: "waypoint-point", source: "field-waypoints", type: "circle", paint: {
      "circle-radius": 6.5, "circle-color": "#0f172a", "circle-stroke-width": 2.5, "circle-stroke-color": halo } },
    { id: "search-pin", source: "field-search", type: "circle", paint: {
      "circle-radius": 7.5, "circle-color": "#2563eb", "circle-stroke-width": 2.8, "circle-stroke-color": halo } },
    { id: "inspect-pin", source: "field-inspect", type: "circle", paint: {
      "circle-radius": 6.5, "circle-color": "transparent", "circle-stroke-width": 2.5, "circle-stroke-color": "#2563eb" } },
    { id: "location-point", source: "field-location", type: "circle", paint: {
      "circle-radius": 7.5, "circle-color": "#2563eb", "circle-stroke-width": 3, "circle-stroke-color": halo } },
  ] as LayerSpecification[];
}
