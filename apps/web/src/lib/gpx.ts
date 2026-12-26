import type { Bounds, LngLat, RouteResponse } from "./api";
import { extend, feature, featureCollection, unwrapPath, type Feature, type FeatureCollection } from "./geo";

export interface ParsedGPX {
  data: FeatureCollection;
  bounds: Bounds;
}

const GPX_NAMESPACES = [null, "http://www.topografix.com/GPX/1/0", "http://www.topografix.com/GPX/1/1"];
const PARSER_ERROR_NAMESPACES = ["http://www.mozilla.org/newlayout/xml/parsererror.xml", "http://www.w3.org/1999/xhtml"];
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

// Decodes a GPX file with the encoding it declares. File.text() assumes UTF-8 and
// would turn the accents in a Latin-1 or UTF-16 file into replacement characters.
export function decodeGPX(bytes: Uint8Array): string {
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const declared = /^(?:\xef\xbb\xbf)?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/.exec(head)?.[1];
  // A declaration readable as single bytes cannot belong to a UTF-16 file.
  const encoding = bom ?? (declared && !/^utf-?16/i.test(declared) ? declared : "utf-8");
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // The declared name is not a known encoding.
  }
}

// Reads tracks, routes and waypoints from GPX 1.0/1.1 in document order:
// track segments, then routes, then waypoints.
export function parseGPX(xml: string, parser: DOMParser = new DOMParser()): ParsedGPX {
  const doc = parser.parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  const parserError = PARSER_ERROR_NAMESPACES.some(ns => doc.getElementsByTagNameNS(ns, "parsererror").length > 0);
  if (doc.doctype || parserError || root?.localName !== "gpx" || !GPX_NAMESPACES.includes(root.namespaceURI)) {
    throw new Error("Choose a valid GPX document.");
  }

  let bounds: Bounds | null = null;
  const features: Feature[] = [];
  const children = (element: Element, name: string) =>
    Array.from(element.children).filter(child => child.localName === name && child.namespaceURI === root.namespaceURI);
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
  const point = (element: Element): LngLat => {
    const read: LngLat = [coordinate(element, "lon", 180), coordinate(element, "lat", 90)];
    const lngLat: LngLat = previous ? unwrapPath([previous, read])[1]! : read;
    previous = lngLat;
    bounds = extend(bounds, lngLat);
    return lngLat;
  };
  const addPath = (points: LngLat[]) => {
    if (points.length === 0) return;
    features.push(points.length === 1 ? feature("Point", points[0]) : feature("LineString", points));
  };

  for (const track of children(root, "trk")) {
    for (const segment of children(track, "trkseg")) addPath(children(segment, "trkpt").map(point));
  }
  for (const route of children(root, "rte")) addPath(children(route, "rtept").map(point));
  for (const waypoint of children(root, "wpt")) features.push(feature("Point", point(waypoint)));
  if (!features.length || !bounds) throw new Error("This GPX has no track, route or waypoint coordinates.");
  return { data: featureCollection(features), bounds };
}

export interface Breadcrumb {
  lon: number;
  lat: number;
  ele?: number | undefined;
  time: string;
}

const escapeXML = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function buildGPX(name: string, points: Breadcrumb[]): string {
  const trkpts = points
    .map(p => {
      const ele = p.ele !== undefined && Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : "";
      return `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}<time>${escapeXML(p.time)}</time></trkpt>`;
    })
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">`,
    `  <trk>`,
    `    <name>${escapeXML(name)}</name>`,
    `    <trkseg>`,
    trkpts,
    `    </trkseg>`,
    `  </trk>`,
    `</gpx>`,
  ].join("\n");
}

// Serializes a calculated route into a standalone GPX 1.1 file for offline GPS units.
export function buildRouteGPX(route: RouteResponse, name = `Talus ${route.costing} route`): string {
  const coords = route.geometry.coordinates;
  const start = coords[0];
  const end = coords[coords.length - 1];
  const profile = route.elevationProfile ?? [];
  const hasPerVertexEle = profile.length === coords.length;
  const wpts: string[] = [];
  if (start) wpts.push(`  <wpt lat="${start[1].toFixed(6)}" lon="${start[0].toFixed(6)}"><name>Start</name></wpt>`);
  if (end && coords.length > 1) wpts.push(`  <wpt lat="${end[1].toFixed(6)}" lon="${end[0].toFixed(6)}"><name>Destination</name></wpt>`);
  const trkpts = coords
    .map(([lon, lat], idx) => {
      const eleVal = hasPerVertexEle ? profile[idx]?.elevationM : undefined;
      const ele = eleVal !== undefined && Number.isFinite(eleVal) ? `<ele>${eleVal.toFixed(1)}</ele>` : "";
      return `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${ele}</trkpt>`;
    })
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">`,
    ...wpts,
    `  <trk>`,
    `    <name>${escapeXML(name)}</name>`,
    `    <desc>${escapeXML(`${route.distanceKm.toFixed(1)} km · ${route.costing}`)}</desc>`,
    `    <trkseg>`,
    trkpts,
    `    </trkseg>`,
    `  </trk>`,
    `</gpx>`,
  ].join("\n");
}
