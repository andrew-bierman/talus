// Pure MapLibre style builders for the field explorer. Everything here returns
// plain style JSON so it can be unit-tested without a WebGL context.
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, RasterDEMSourceSpecification, SourceSpecification } from "maplibre-gl";
import type { Bounds, LibraryEntry, LngLat } from "./api";
import { contains, intersectsBounds } from "./geo";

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
    ground: "#f5f5f2",
    earth: "#f5f5f2",
    landuse: "#ebf0e7",
    landcover: "#dfecdc",
    water: "#a8d5f0",
    buildings: "#e6e5e0",
    roads: "#8e8e93",
    roadCasing: "#ffffff",
    highway: "#f5a623",
    majorRoad: "#7c7c82",
    minorRoad: "#a5a5ab",
    pathRoad: "#8b8175",
    boundaries: "#98989f",
    pois: "#3a3a3c",
    labelPrimary: "#1d1d1f",
    labelRoad: "#3a3a3c",
    labelWater: "#216799",
    labelContour: "#706252",
    labelHalo: "#ffffff",
    mvumCasing: "#ffffff",
    contourLine: "#a39583",
    contourIndex: "#7d6e5b",
    fallbackFill: "#eaeae5",
    fallbackLine: "#8e8e93",
    fallbackCircle: "#3a3a3c",
  },
  night: {
    ground: "#08090c",
    earth: "#0d1014",
    landuse: "#111716",
    landcover: "#121b18",
    water: "#0e263a",
    buildings: "#171c22",
    roads: "#636366",
    roadCasing: "#050608",
    highway: "#ff9f0a",
    majorRoad: "#8e8e93",
    minorRoad: "#48484a",
    pathRoad: "#5c5750",
    boundaries: "#48484a",
    pois: "#aeaeb2",
    labelPrimary: "#f5f5f7",
    labelRoad: "#d1d1d6",
    labelWater: "#6ec1f5",
    labelContour: "#9e9282",
    labelHalo: "#08090c",
    mvumCasing: "#08090c",
    contourLine: "#6b6154",
    contourIndex: "#8f8270",
    fallbackFill: "#14181e",
    fallbackLine: "#636366",
    fallbackCircle: "#aeaeb2",
  },
};

export const AGENCY_COLORS = {
  blm: "#d69e2e",
  usfs: "#348a57",
  nps: "#7b61a6",
  state: "#2e7bb8",
  wildlife: "#2b8a87",
  private: "#8e8e93",
} as const;

export const MVUM_COLORS = { yearlong: "#d93829", seasonal: "#ff9500" } as const;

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
const BASEMAP_ORDER_SET = new Set(BASEMAP_ORDER);

const GEOM_POLYGON_FILTER = filter(["==", ["geometry-type"], "Polygon"]);
const GEOM_LINE_FILTER = filter(["==", ["geometry-type"], "LineString"]);
const GEOM_POINT_FILTER = filter(["==", ["geometry-type"], "Point"]);
const GEOM_POLY_OR_LINE_FILTER = filter(["in", ["geometry-type"], ["literal", ["Polygon", "LineString"]]]);

function buildRoadColor(theme: Theme): ExpressionSpecification {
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

const ROAD_COLOR_BY_THEME: Record<Theme, ExpressionSpecification> = {
  day: buildRoadColor("day"),
  night: buildRoadColor("night"),
};

const ROAD_CASING_WIDTH_EXPR = expr([
  "interpolate", ["linear"], ["zoom"],
  10, ["match", kind, "highway", 3.2, "major_road", 2.4, "path", 1.6, "track", 1.6, 1.8],
  14, ["match", kind, "highway", 6.2, "major_road", 4.8, "path", 2.6, "track", 2.8, 3.4],
]);

const ROAD_LINE_WIDTH_EXPR = expr([
  "interpolate", ["linear"], ["zoom"],
  9, ["match", kind, "highway", 1.7, "major_road", 1.3, "path", 1.0, "track", 1.1, 0.9],
  14, ["match", kind, "highway", 3.8, "major_road", 2.8, "path", 1.3, "track", 1.4, 1.9],
]);

export function vectorColor(name: string, layerKind: "fill" | "line" | "circle", theme: Theme): string {
  const palette = PALETTES[theme];
  if (PALETTE_KEYS.has(name)) return palette[name as keyof Palette];
  if (name === "transportation") return palette.roads;
  return layerKind === "fill" ? palette.fallbackFill : layerKind === "line" ? palette.fallbackLine : palette.fallbackCircle;
}

export function roadColor(theme: Theme): ExpressionSpecification {
  return ROAD_COLOR_BY_THEME[theme];
}

// Protomaps-style vector basemap with cased road hierarchy and optional SDF labels.
export function basemapLayers(vectorLayerIDs: string[], theme: Theme, visible: boolean, opacity: number, glyphs: Glyphs | null): BasemapStyle {
  const names = new Set(vectorLayerIDs);
  const ordered: string[] = [];
  for (let i = 0; i < BASEMAP_ORDER.length; i++) {
    const n = BASEMAP_ORDER[i]!;
    if (names.has(n)) ordered.push(n);
  }
  for (const n of names) {
    if (!BASEMAP_ORDER_SET.has(n)) ordered.push(n);
  }
  const visibility = visible ? "visible" : "none";
  const p = PALETTES[theme];
  const style: BasemapStyle = { underlay: [], overlay: [], labels: [], meta: [] };

  for (const name of ordered) {
    const id = `${name}-fill`;
    const layer = {
      id, type: "fill", source: "archive", "source-layer": name, layout: { visibility },
      filter: GEOM_POLYGON_FILTER,
      paint: { "fill-color": vectorColor(name, "fill", theme), "fill-opacity": opacity },
    } as LayerSpecification;
    (name === "buildings" ? style.overlay : style.underlay).push(layer);
    style.meta.push({ id, name, kind: "fill" });
  }

  for (const name of ordered) {
    if (name === "roads" || name === "transportation") {
      style.overlay.push({
        id: `${name}-casing`, type: "line", source: "archive", "source-layer": name, minzoom: 10,
        layout: { visibility }, filter: GEOM_LINE_FILTER,
        paint: { "line-color": p.roadCasing, "line-opacity": 0.78 * opacity, "line-width": ROAD_CASING_WIDTH_EXPR },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-casing`, name, kind: "line", role: "road-casing" });
      style.overlay.push({
        id: `${name}-line`, type: "line", source: "archive", "source-layer": name,
        layout: { visibility }, filter: GEOM_LINE_FILTER,
        paint: { "line-color": roadColor(theme), "line-opacity": opacity, "line-width": ROAD_LINE_WIDTH_EXPR },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-line`, name, kind: "line", role: "road-hierarchy" });
    } else {
      style.overlay.push({
        id: `${name}-line`, type: "line", source: "archive", "source-layer": name,
        layout: { visibility }, filter: GEOM_LINE_FILTER,
        paint: { "line-color": vectorColor(name, "line", theme), "line-opacity": opacity, "line-width": name === "boundaries" ? 1.1 : 1.3 },
      } as LayerSpecification);
      style.meta.push({ id: `${name}-line`, name, kind: "line" });
    }
  }

  for (const name of ordered) {
    const id = `${name}-circle`;
    style.overlay.push({
      id, type: "circle", source: "archive", "source-layer": name, layout: { visibility },
      filter: GEOM_POINT_FILTER,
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

const AGENCY_COLOR_EXPR: ExpressionSpecification = expr([
  "case",
  ["in", "BLM", agency], AGENCY_COLORS.blm,
  ["any", ["in", "USFS", agency], ["==", agency, "FS"], ["in", "FOREST", agency]], AGENCY_COLORS.usfs,
  ["any", ["in", "NPS", agency], ["in", "PARK", agency]], AGENCY_COLORS.nps,
  ["any", ["==", agency, "STA"], ["in", "STATE", agency], ["==", agency, "SLB"], ["==", agency, "LOCAL"]], AGENCY_COLORS.state,
  ["any", ["in", "USFW", agency], ["in", "FWS", agency], ["==", agency, "BOR"], ["in", "USBR", agency]], AGENCY_COLORS.wildlife,
  isPrivate, AGENCY_COLORS.private,
  AGENCY_COLORS.blm,
]);

export function agencyColor(): ExpressionSpecification {
  return AGENCY_COLOR_EXPR;
}

export const agencyFillOpacity = (scale: number) => expr(["case", isPrivate, 0.03 * scale, 0.16 * scale]);

const seasonalText = expr(["downcase", ["to-string", ["coalesce", ["get", "seasonal"], ["get", "SEASONAL"], ["get", "mvum_symbol_name"], ""]]]);
export const MVUM_SEASONAL_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], ["in", "seasonal", seasonalText]]);
export const MVUM_YEARLONG_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], ["!", ["in", "seasonal", seasonalText]]]);

const contourElevation = expr(["to-number", ["coalesce", ["get", "ele"], ["get", "elev_m"], ["get", "ELEV"], ["get", "elevation"], ["get", "CONTOUR"], 0]]);
const isIndexContour = expr(["any",
  ["==", ["get", "index"], 1], ["==", ["get", "index"], true], ["==", ["get", "INDEX"], 1],
  ["all", [">", contourElevation, 0], ["==", ["%", contourElevation, 100], 0]],
]);
const CONTOUR_REGULAR_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], ["!", isIndexContour]]);
const CONTOUR_INDEX_FILTER = filter(["all", ["==", ["geometry-type"], "LineString"], isIndexContour]);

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
      { ...base, id: `${id}-fill`, type: "fill", layout, filter: GEOM_POLYGON_FILTER,
        paint: { "fill-color": AGENCY_COLOR_EXPR, "fill-opacity": agencyFillOpacity(scale) } },
      { ...base, id: `${id}-line`, type: "line", layout, filter: GEOM_POLY_OR_LINE_FILTER,
        paint: { "line-color": AGENCY_COLOR_EXPR, "line-opacity": 0.75 * scale, "line-width": 1.25 } },
    );
  } else if (entry.role === "mvum") {
    layers.push(
      { ...base, id: `${id}-casing`, type: "line", layout, filter: GEOM_LINE_FILTER,
        paint: { "line-color": p.mvumCasing, "line-opacity": 0.72 * scale, "line-width": 5 } },
      { ...base, id: `${id}-line`, type: "line", layout, filter: MVUM_YEARLONG_FILTER,
        paint: { "line-color": MVUM_COLORS.yearlong, "line-opacity": scale, "line-width": 3.1 } },
      { ...base, id: `${id}-seasonal`, type: "line", layout, filter: MVUM_SEASONAL_FILTER,
        paint: { "line-color": MVUM_COLORS.seasonal, "line-opacity": scale, "line-width": 3, "line-dasharray": [2.3, 1.2] } },
    );
  } else if (entry.role === "contours") {
    layers.push(
      { ...base, id: `${id}-line`, type: "line", layout, filter: CONTOUR_REGULAR_FILTER,
        paint: { "line-color": p.contourLine, "line-opacity": 0.45 * scale, "line-width": 0.9 } },
      { ...base, id: `${id}-index`, type: "line", layout, filter: CONTOUR_INDEX_FILTER,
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

export const TERRAIN_3D_EXAGGERATION = 1.35;
export const TERRAIN_3D_PITCH = 52;
export const TERRAIN_3D_FALLBACK_PITCH = 45;

export const demSourceID = (entry: Pick<LibraryEntry, "id">) => `dem-${entry.id}`;

export function demSourceSpec(entry: Pick<LibraryEntry, "id">, origin: string): RasterDEMSourceSpecification {
  return {
    type: "raster-dem",
    url: `pmtiles://${origin}/archives/${entry.id}`,
    tileSize: 256,
    encoding: "terrarium",
  };
}

// Selects the offline Terrarium RGB elevation-dem archive covering the current viewport,
// preferring an archive that contains the viewport center.
export function selectDemForView(
  dems: readonly LibraryEntry[],
  viewBounds: Bounds | null,
  viewCenter?: LngLat | null,
): LibraryEntry | null {
  if (dems.length === 0) return null;
  if (viewCenter) {
    const centered = dems.find(entry => contains(entry.bounds, viewCenter));
    if (centered) return centered;
  }
  if (viewBounds) {
    const intersecting = dems.find(entry => intersectsBounds(entry.bounds, viewBounds));
    if (intersecting) return intersecting;
  }
  return null;
}

export type FieldSourceID =
  | "field-preview" | "field-bbox" | "field-route" | "field-route-compare" | "field-route-stops" | "field-route-scrub"
  | "field-measure" | "field-gpx" | "field-recorded"
  | "field-waypoints" | "field-search" | "field-inspect" | "field-location";

export const FIELD_SOURCES: FieldSourceID[] = [
  "field-preview", "field-bbox", "field-route", "field-route-compare", "field-route-stops", "field-route-scrub",
  "field-measure", "field-gpx", "field-recorded",
  "field-waypoints", "field-search", "field-inspect", "field-location",
];

const FIELD_LAYERS_CACHE: LayerSpecification[] = (() => {
  const halo = "#ffffff";
  const blue = "#007aff";
  const indigo = "#5856d6";
  const dot = (id: string, source: FieldSourceID, r: number, color: unknown, sw: number, sc = halo, f?: FilterSpecification) =>
    ({ id, source, type: "circle", ...(f ? { filter: f } : {}), paint: { "circle-radius": r, "circle-color": color, "circle-stroke-width": sw, "circle-stroke-color": sc } });
  const stroke = (id: string, source: FieldSourceID, w: number, color: string, dash?: number[], f?: FilterSpecification) =>
    ({ id, source, type: "line", ...(f ? { filter: f } : {}), paint: { "line-width": w, "line-color": color, ...(dash ? { "line-dasharray": dash } : {}) } });
  const waypointColor = expr([
    "match",
    ["get", "category"],
    "camp", "#34c759",
    "trailhead", "#007aff",
    "water", "#32ade6",
    "hazard", "#ff3b30",
    "fuel", "#ff9500",
    "pass", "#af52de",
    "#ff9500",
  ]);
  return [
    { id: "preview-box-fill", source: "field-preview", type: "fill", paint: { "fill-color": blue, "fill-opacity": 0.09 } },
    stroke("preview-box-outline", "field-preview", 2, blue, [3, 1.8]),
    { id: "bbox-draw-fill", source: "field-bbox", type: "fill", filter: GEOM_POLYGON_FILTER, paint: { "fill-color": blue, "fill-opacity": 0.12 } },
    stroke("bbox-draw-outline", "field-bbox", 2.2, blue, [2.4, 1.4], GEOM_POLYGON_FILTER),
    dot("bbox-draw-corners", "field-bbox", 4.2, blue, 2, halo, GEOM_POINT_FILTER),
    stroke("route-compare-outline", "field-route-compare", 5.5, halo),
    stroke("route-compare-line", "field-route-compare", 3.2, indigo, [2.4, 1.6]),
    stroke("route-outline", "field-route", 7.5, halo),
    stroke("route-line", "field-route", 4.5, blue),
    dot("route-stops", "field-route-stops", 6, expr(["match", ["get", "stop"], "start", "#34c759", "end", "#ff3b30", blue]), 2.5),
    dot("route-scrub-point", "field-route-scrub", 7, "#ff9500", 3, halo),
    stroke("measure-outline", "field-measure", 5.5, halo, undefined, GEOM_LINE_FILTER),
    stroke("measure-line", "field-measure", 2.8, "#ff9500", [2.2, 1.4], GEOM_LINE_FILTER),
    dot("measure-vertices", "field-measure", 5, "#ff9500", 2.2, halo, GEOM_POINT_FILTER),
    stroke("gpx-outline", "field-gpx", 6.5, halo),
    stroke("gpx-line", "field-gpx", 4, indigo),
    dot("gpx-point", "field-gpx", 5.5, indigo, 2),
    stroke("recorded-outline", "field-recorded", 6.5, halo),
    stroke("recorded-line", "field-recorded", 4, blue),
    dot("recorded-point", "field-recorded", 4.5, blue, 1.8),
    dot("waypoint-point", "field-waypoints", 6.5, waypointColor, 2.5),
    dot("search-pin", "field-search", 7.5, "#ff3b30", 2.8),
    dot("inspect-pin", "field-inspect", 7, "rgba(0, 122, 255, 0.14)", 2.5, blue),
    dot("location-point", "field-location", 7.5, blue, 3),
  ] as LayerSpecification[];
})();

export function fieldLayers(): LayerSpecification[] {
  return FIELD_LAYERS_CACHE;
}
