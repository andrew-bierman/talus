import type { Bounds, ElevationPoint, LngLat, RouteResponse } from "./api";
import { feature, featureCollection, haversineKm, type Feature, type FeatureCollection } from "./geo";

export interface GpxTelemetry {
  points: number;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  durationSeconds: number | null;
  minElevationM: number | null;
  maxElevationM: number | null;
  elevationProfile: ElevationPoint[];
}

export interface ParsedGPX {
  data: FeatureCollection;
  bounds: Bounds;
  telemetry: GpxTelemetry;
}

const PROFILE_LIMIT = 128;
const PROFILE_REDUCE_AT = PROFILE_LIMIT * 2;

const GPX_NAMESPACES = [null, "http://www.topografix.com/GPX/1/0", "http://www.topografix.com/GPX/1/1"];
const GPX_NAMESPACE_SET = new Set<string | null>(GPX_NAMESPACES);
const PARSER_ERROR_NAMESPACES = ["http://www.mozilla.org/newlayout/xml/parsererror.xml", "http://www.w3.org/1999/xhtml"];
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const XML_ENCODING_RE = /^(?:\xef\xbb\xbf)?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/;
const UTF16_RE = /^utf-?16/i;
const LATIN1_DECODER = new TextDecoder("latin1");
const UTF8_DECODER = new TextDecoder("utf-8");

// Decodes a GPX file with the encoding it declares. File.text() assumes UTF-8 and
// would turn the accents in a Latin-1 or UTF-16 file into replacement characters.
export function decodeGPX(bytes: Uint8Array): string {
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  const head = LATIN1_DECODER.decode(bytes.subarray(0, 200));
  const declared = XML_ENCODING_RE.exec(head)?.[1];
  // A declaration readable as single bytes cannot belong to a UTF-16 file.
  const encoding = bom ?? (declared && !UTF16_RE.test(declared) ? declared : "utf-8");
  const lower = encoding.toLowerCase();
  if (lower === "utf-8" || lower === "utf8") return UTF8_DECODER.decode(bytes);
  if (lower === "latin1" || lower === "iso-8859-1" || lower === "iso8859-1") return LATIN1_DECODER.decode(bytes);
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return UTF8_DECODER.decode(bytes); // The declared name is not a known encoding.
  }
}

// Keeps the elevation sparkline bounded without buffering every point of huge
// imported tracks. Peaks are already summarized separately in ascent/descent.
function reduceProfile(profile: ElevationPoint[]): ElevationPoint[] {
  const last = profile[profile.length - 1]!;
  const reduced: ElevationPoint[] = [];
  for (let i = 0; i < profile.length; i += 2) reduced.push(profile[i]!);
  if (reduced[reduced.length - 1] !== last) reduced.push(last);
  return reduced;
}

// Reads tracks, routes and waypoints from GPX 1.0/1.1 in document order:
// track segments, then routes, then waypoints. Telemetry is accumulated in the
// same pass so large imported tracks do not need a second traversal.
export function parseGPX(xml: string, parser: DOMParser = new DOMParser()): ParsedGPX {
  const doc = parser.parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  const parserError = PARSER_ERROR_NAMESPACES.some(ns => doc.getElementsByTagNameNS(ns, "parsererror").length > 0);
  if (doc.doctype || parserError || root?.localName !== "gpx" || !GPX_NAMESPACE_SET.has(root.namespaceURI)) {
    throw new Error("Choose a valid GPX document.");
  }
  const rootNamespace = root.namespaceURI;

  const features: Feature[] = [];
  const matchingChildren = (element: Element, name: string): Element[] => {
    const out: Element[] = [];
    const children = element.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.localName === name && child.namespaceURI === rootNamespace) out.push(child);
    }
    return out;
  };
  const coordinate = (element: Element, name: string, limit: number) => {
    const value = element.getAttribute(name)?.trim();
    if (!value || !DECIMAL.test(value) || Math.abs(Number(value)) > limit) {
      throw new Error("The GPX contains an invalid coordinate.");
    }
    return Number(value);
  };

  // Each point stays within half a world of the last, so a file that crosses the
  // antimeridian has continuous lines and tight bounds that may pass ±180.
  let previous: LngLat | null = null;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let points = 0;
  let distanceKm = 0;
  let ascentM = 0;
  let descentM = 0;
  let minElevationM: number | null = null;
  let maxElevationM: number | null = null;
  let minTime = Infinity;
  let maxTime = -Infinity;
  let profile: ElevationPoint[] = [];

  const scratch: { elevationM: number | null; timeMs: number | null } = { elevationM: null, timeMs: null };
  const readPoint = (element: Element, withTelemetry: boolean) => {
    const readLon = coordinate(element, "lon", 180);
    const readLat = coordinate(element, "lat", 90);
    const nextLon = previous === null ? readLon : readLon - Math.round((readLon - previous[0]) / 360) * 360;
    const point: LngLat = [nextLon, readLat];
    previous = point;
    if (nextLon < minLon) minLon = nextLon;
    if (nextLon > maxLon) maxLon = nextLon;
    if (readLat < minLat) minLat = readLat;
    if (readLat > maxLat) maxLat = readLat;
    points++;
    if (!withTelemetry) return point;

    let elevationM: number | null = null;
    let timeMs: number | null = null;
    const children = element.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.namespaceURI !== rootNamespace) continue;
      if (child.localName === "ele") {
        const text = child.textContent?.trim();
        if (text && DECIMAL.test(text)) {
          const value = Number(text);
          if (Number.isFinite(value)) elevationM = value;
        }
      } else if (child.localName === "time") {
        const text = child.textContent?.trim();
        if (text) {
          const value = Date.parse(text);
          if (Number.isFinite(value)) timeMs = value;
        }
      }
    }
    scratch.elevationM = elevationM;
    scratch.timeMs = timeMs;
    return point;
  };

  const addPath = (container: Element, pointName: string) => {
    const pathPoints: LngLat[] = [];
    let previousPoint: LngLat | null = null;
    let previousElevationM: number | null = null;
    const children = container.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (child.localName !== pointName || child.namespaceURI !== rootNamespace) continue;
      const point = readPoint(child, true);
      const elevationM = scratch.elevationM;
      const timeMs = scratch.timeMs;
      if (previousPoint) distanceKm += haversineKm(previousPoint, point);
      if (elevationM !== null) {
        if (minElevationM === null || elevationM < minElevationM) minElevationM = elevationM;
        if (maxElevationM === null || elevationM > maxElevationM) maxElevationM = elevationM;
        if (previousElevationM !== null) {
          const delta = elevationM - previousElevationM;
          if (delta > 0) ascentM += delta;
          else descentM -= delta;
        }
        previousElevationM = elevationM;
        profile.push({ distanceKm, elevationM });
        if (profile.length > PROFILE_REDUCE_AT) profile = reduceProfile(profile);
      } else {
        previousElevationM = null;
      }
      if (timeMs !== null) {
        if (timeMs < minTime) minTime = timeMs;
        if (timeMs > maxTime) maxTime = timeMs;
      }
      pathPoints.push(point);
      previousPoint = point;
    }
    if (pathPoints.length === 0) return;
    features.push(pathPoints.length === 1 ? feature("Point", pathPoints[0]) : feature("LineString", pathPoints));
  };

  for (const track of matchingChildren(root, "trk")) {
    for (const segment of matchingChildren(track, "trkseg")) addPath(segment, "trkpt");
  }
  for (const route of matchingChildren(root, "rte")) addPath(route, "rtept");
  for (const waypoint of matchingChildren(root, "wpt")) {
    features.push(feature("Point", readPoint(waypoint, false)));
  }
  if (!features.length || minLon === Infinity) throw new Error("This GPX has no track, route or waypoint coordinates.");
  while (profile.length > PROFILE_LIMIT) profile = reduceProfile(profile);
  const bounds: Bounds = [minLon, minLat, maxLon, maxLat];
  const durationSeconds = maxTime > minTime ? (maxTime - minTime) / 1000 : null;
  return {
    data: featureCollection(features),
    bounds,
    telemetry: {
      points,
      distanceKm,
      ascentM,
      descentM,
      durationSeconds,
      minElevationM,
      maxElevationM,
      elevationProfile: profile,
    },
  };
}

export interface Breadcrumb {
  lon: number;
  lat: number;
  ele?: number | undefined;
  time: string;
}

const XML_SPECIAL_RE = /[&<>"]/;
const XML_SPECIAL_GLOBAL_RE = /[&<>"]/g;
const XML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

const escapeXML = (text: string) =>
  XML_SPECIAL_RE.test(text) ? text.replace(XML_SPECIAL_GLOBAL_RE, ch => XML_ENTITIES[ch]!) : text;

export function buildGPX(name: string, points: Breadcrumb[]): string {
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">`,
    `  <trk>`,
    `    <name>${escapeXML(name)}</name>`,
    `    <trkseg>`,
  ];
  if (points.length === 0) {
    lines.push("");
  } else {
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const ele = p.ele !== undefined && Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : "";
      lines.push(`      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}<time>${escapeXML(p.time)}</time></trkpt>`);
    }
  }
  lines.push(`    </trkseg>`, `  </trk>`, `</gpx>`);
  return lines.join("\n");
}

// Serializes a calculated route into a standalone GPX 1.1 file for offline GPS units.
export function buildRouteGPX(route: RouteResponse, name = `Talus ${route.costing} route`): string {
  const coords = route.geometry.coordinates;
  const start = coords[0];
  const end = coords[coords.length - 1];
  const profile = route.elevationProfile ?? [];
  const hasPerVertexEle = profile.length === coords.length;
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">`,
  ];
  if (start) lines.push(`  <wpt lat="${start[1].toFixed(6)}" lon="${start[0].toFixed(6)}"><name>Start</name></wpt>`);
  if (end && coords.length > 1) lines.push(`  <wpt lat="${end[1].toFixed(6)}" lon="${end[0].toFixed(6)}"><name>Destination</name></wpt>`);
  lines.push(
    `  <trk>`,
    `    <name>${escapeXML(name)}</name>`,
    `    <desc>${escapeXML(`${route.distanceKm.toFixed(1)} km · ${route.costing}`)}</desc>`,
    `    <trkseg>`,
  );
  if (coords.length === 0) {
    lines.push("");
  } else {
    for (let idx = 0; idx < coords.length; idx++) {
      const [lon, lat] = coords[idx]!;
      const eleVal = hasPerVertexEle ? profile[idx]?.elevationM : undefined;
      const ele = eleVal !== undefined && Number.isFinite(eleVal) ? `<ele>${eleVal.toFixed(1)}</ele>` : "";
      lines.push(`      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${ele}</trkpt>`);
    }
  }
  lines.push(`    </trkseg>`, `  </trk>`, `</gpx>`);
  return lines.join("\n");
}
