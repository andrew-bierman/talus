import { describe, expect, test } from "bun:test";
import { documentURL, isAdvisoryExpired, type LibraryEntry } from "./api";
import {
  AGENCY_COLORS, agencyColor, agencyFillOpacity, basemapLayers, basemapPaint, fieldLayers,
  GLYPH_STACKS, glyphTemplateURL, MVUM_COLORS, MVUM_SEASONAL_FILTER, MVUM_YEARLONG_FILTER,
  overlayOpacityPaint, overlayStyle, PALETTES,
} from "./cartography";
import {
  bboxPolygon, bufferBounds, contains, elevationSparkline, extend, formatBounds, formatBytes,
  formatDuration, haversineKm, parseLngLat, pathKm,
} from "./geo";
import { buildGPX, parseGPX } from "./gpx";

interface MiniNode {
  localName: string;
  namespaceURI: string | null;
  attrs: Record<string, string>;
  children: MiniNode[];
  getAttribute(name: string): string | null;
}

// Minimal XML parser implementing the DOMParser subset used by parseGPX so pure
// unit tests run in Bun without pulling in a synthetic browser DOM dependency.
function miniDOMParser(): DOMParser {
  return {
    parseFromString(xml: string): Document {
      const hasDoctype = /<!DOCTYPE/i.test(xml);
      const stack: MiniNode[] = [];
      let root: MiniNode | null = null;
      let broken = false;
      const cleaned = xml.replace(/<\?xml[^?]*\?>/g, "").trim();
      const tagRe = /<\/?([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
      let cursor = 0;
      let match: RegExpExecArray | null;
      while ((match = tagRe.exec(cleaned)) !== null) {
        const raw = match[0];
        const name = match[1]!;
        const attrChunk = match[2] ?? "";
        const selfClose = match[3] === "/";
        const closing = raw.startsWith("</");
        cursor = match.index + raw.length;
        if (closing) {
          const top = stack.pop();
          if (!top || top.localName !== name) {
            broken = true;
            break;
          }
          continue;
        }
        const attrs: Record<string, string> = {};
        for (const attr of attrChunk.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
          attrs[attr[1]!] = attr[2]!;
        }
        const ns = attrs.xmlns ?? stack[stack.length - 1]?.namespaceURI ?? null;
        const node: MiniNode = {
          localName: name,
          namespaceURI: ns,
          attrs,
          children: [],
          getAttribute: attr => (attr in attrs ? attrs[attr]! : null),
        };
        if (stack.length > 0) stack[stack.length - 1]!.children.push(node);
        else if (!root) root = node;
        else broken = true;
        if (!selfClose) stack.push(node);
      }
      if (stack.length > 0 || !root || cursor === 0) broken = true;
      return {
        doctype: hasDoctype ? ({} as DocumentType) : null,
        documentElement: root as unknown as HTMLElement,
        getElementsByTagNameNS: (_ns: string, tag: string) =>
          broken && tag === "parsererror" ? ([{}] as unknown as HTMLCollectionOf<Element>) : ([] as unknown as HTMLCollectionOf<Element>),
      } as unknown as Document;
    },
  } as DOMParser;
}

function containsNestedZoom(expr: unknown, depth = 0): boolean {
  if (!Array.isArray(expr)) return false;
  if (expr[0] === "interpolate" || expr[0] === "step") {
    if (depth > 0) return true;
    return expr.slice(3).some(item => containsNestedZoom(item, depth + 1));
  }
  if (expr[0] === "zoom" && depth > 0) return true;
  return expr.some(item => containsNestedZoom(item, depth + 1));
}

describe("cartography", () => {
  test("preserves literal MapLibre glyph template braces", () => {
    const url = glyphTemplateURL("http://127.0.0.1:8090");
    expect(url).toBe("http://127.0.0.1:8090/vendor/glyphs/{fontstack}/{range}.pbf");
    expect(url).not.toContain("%7B");
    expect(url).not.toContain("%7D");
  });

  test("builds cased road hierarchy, SDF symbol labels, and top-level zoom interpolations", () => {
    const glyphs = { regular: GLYPH_STACKS.regular, medium: GLYPH_STACKS.medium };
    const style = basemapLayers(["earth", "water", "roads", "pois", "places", "buildings"], "day", true, 1, glyphs);

    expect(style.underlay.map(layer => layer.id)).toEqual(["earth-fill", "water-fill", "roads-fill", "pois-fill", "places-fill"]);
    expect(style.overlay.some(layer => layer.id === "buildings-fill")).toBe(true);
    expect(style.overlay.some(layer => layer.id === "roads-casing")).toBe(true);
    expect(style.overlay.some(layer => layer.id === "roads-line")).toBe(true);
    expect(style.labels.map(layer => layer.id)).toEqual(["water-label", "roads-label", "pois-label", "places-label"]);

    for (const layer of [...style.underlay, ...style.overlay, ...style.labels]) {
      const record = layer as unknown as { paint?: Record<string, unknown>; layout?: Record<string, unknown> };
      for (const value of [...Object.values(record.paint ?? {}), ...Object.values(record.layout ?? {})]) {
        expect(containsNestedZoom(value)).toBe(false);
      }
    }

    const nightGround = PALETTES.night.ground;
    expect(nightGround).toBe("#121a17");
    const roadMeta = style.meta.find(meta => meta.role === "road-casing")!;
    expect(basemapPaint(roadMeta, "night")).toEqual({ "line-color": PALETTES.night.roadCasing });
  });

  test("styles BLM/USFS land-management, yearlong/seasonal MVUM, and 3DEP contours", () => {
    const baseEntry: LibraryEntry = {
      id: "abc123",
      title: "Overlay",
      source: "https://example.org",
      attribution: "USFS",
      license: "Public Domain",
      bytes: 1024,
      sha256: "0".repeat(64),
      bounds: [-106.55, 39.13, -106.14, 39.4],
    };

    const land = overlayStyle({ entry: { ...baseEntry, format: "geojson", role: "land-management" }, visible: true, opacity: 0.8 }, 0, "day", null)!;
    expect(land.contours).toBe(false);
    expect(land.layers.map(layer => layer.id)).toEqual(["overlay-abc123-fill", "overlay-abc123-line"]);
    expect(agencyColor()[0]).toBe("case");
    expect(JSON.stringify(agencyColor())).toContain(AGENCY_COLORS.blm);
    expect(JSON.stringify(agencyColor())).toContain(AGENCY_COLORS.usfs);
    expect(agencyFillOpacity(1)[0]).toBe("case");

    const mvum = overlayStyle({
      entry: { ...baseEntry, role: "mvum" },
      visible: true,
      opacity: 1,
      pmtilesURL: "pmtiles://http://127.0.0.1:8090/archives/abc123",
      sourceLayer: "mvum_roads",
    }, 1, "night", null)!;
    expect(mvum.layers.map(layer => layer.id)).toEqual(["overlay-abc123-casing", "overlay-abc123-line", "overlay-abc123-seasonal"]);
    const seasonal = mvum.layers[2] as unknown as { paint: Record<string, unknown>; filter: unknown };
    expect(seasonal.paint["line-color"]).toBe(MVUM_COLORS.seasonal);
    expect(Array.isArray(seasonal.paint["line-dasharray"])).toBe(true);
    expect(seasonal.filter).toEqual(MVUM_SEASONAL_FILTER);
    expect((mvum.layers[1] as unknown as { filter: unknown }).filter).toEqual(MVUM_YEARLONG_FILTER);

    const contours = overlayStyle({
      entry: { ...baseEntry, role: "contours" },
      visible: true,
      opacity: 1,
      pmtilesURL: "pmtiles://http://127.0.0.1:8090/archives/abc123",
      sourceLayer: "contours",
    }, 2, "day", { regular: GLYPH_STACKS.regular, medium: GLYPH_STACKS.medium })!;
    expect(contours.contours).toBe(true);
    expect(contours.layers.map(layer => layer.id)).toEqual(["overlay-abc123-line", "overlay-abc123-index", "overlay-abc123-label"]);
    expect(Object.keys(overlayOpacityPaint({ ...baseEntry, role: "mvum" }, 0.5))).toHaveLength(3);
    expect(fieldLayers().some(layer => layer.id === "recorded-line")).toBe(true);
  });
});

describe("geo, gpx, and api helpers", () => {
  test("computes WGS84 bounds, corridor buffers, distances, and elevation sparklines", () => {
    const box = extend(extend(null, [-106.4, 39.2]), [-106.2, 39.3]);
    expect(box).toEqual([-106.4, 39.2, -106.2, 39.3]);
    expect(contains(box, [-106.3, 39.25])).toBe(true);
    expect(contains(box, [-107.0, 39.25])).toBe(false);

    const buffered = bufferBounds(box, 5);
    expect(buffered[0]).toBeLessThan(-106.44);
    expect(buffered[2]).toBeGreaterThan(-106.15);
    expect(bboxPolygon(box, "Leadville").geometry.type).toBe("Polygon");

    expect(parseLngLat("-106.2925, 39.2508", "Start")).toEqual([-106.2925, 39.2508]);
    expect(() => parseLngLat("200, 39", "Start")).toThrow(/valid WGS84/);
    expect(() => parseLngLat("only-one", "Start")).toThrow(/longitude, latitude/);

    const km = haversineKm([-106.2925, 39.2508], [-106.185, 39.2815]);
    expect(km).toBeGreaterThan(9.5);
    expect(km).toBeLessThan(10.5);
    expect(pathKm([[-106.2925, 39.2508], [-106.185, 39.2815]])).toBeCloseTo(km, 5);

    const spark = elevationSparkline([
      { distanceKm: 0, elevationM: 3094 },
      { distanceKm: 5, elevationM: 3500 },
      { distanceKm: 10, elevationM: 3420 },
      { distanceKm: 14.6, elevationM: 4018 },
    ])!;
    expect(spark.minM).toBe(3094);
    expect(spark.maxM).toBe(4018);
    expect(spark.gainM).toBe(406 + 598);
    expect(spark.line.startsWith("M0.0,")).toBe(true);
    expect(spark.area.endsWith("Z")).toBe(true);

    expect(formatBounds([-106.55, 39.13, -106.14, 39.4])).toContain("106.55°W");
    expect(formatBytes(2_990_379)).toBe("3.0 MB");
    expect(formatDuration(3900)).toBe("1 h 05 min");
  });

  test("round-trips GPX tracks and rejects malformed or out-of-range GPX documents", () => {
    const parser = miniDOMParser();
    const xml = buildGPX("Mosquito & Pass", [
      { lon: -106.2925, lat: 39.2508, ele: 3094, time: "2026-11-30T12:00:00Z" },
      { lon: -106.185, lat: 39.2815, ele: 4018, time: "2026-11-30T12:30:00Z" },
    ]);
    expect(xml).toContain("Mosquito &amp; Pass");
    const parsed = parseGPX(xml, parser);
    expect(parsed.data.features).toHaveLength(1);
    expect(parsed.data.features[0]?.geometry.type).toBe("LineString");
    expect(parsed.bounds).toEqual([-106.2925, 39.2508, -106.185, 39.2815]);

    expect(() => parseGPX(`<gpx><wpt lat="91" lon="0"/></gpx>`, parser)).toThrow(/invalid coordinate/);
    expect(() => parseGPX(`<!DOCTYPE gpx><gpx><wpt lat="39" lon="-106"/></gpx>`, parser)).toThrow(/valid GPX/);
    expect(() => parseGPX(`<gpx><trk></gpx>`, parser)).toThrow(/valid GPX/);
  });

  test("evaluates advisory expiry and encodes manual download URLs", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(isAdvisoryExpired({ expired: false, expiresAt: "2026-11-01T00:00:00Z" }, now)).toBe(true);
    expect(isAdvisoryExpired({ expired: false, expiresAt: "2026-12-15T00:00:00Z" }, now)).toBe(false);
    expect(isAdvisoryExpired({ expired: true, expiresAt: "" }, now)).toBe(true);
    expect(documentURL({
      id: "doc/alpha 1",
      title: "MVUM",
      filename: "mvum.pdf",
      contentType: "application/pdf",
      bytes: 100,
      createdAt: "2026-11-30T00:00:00Z",
    })).toBe("/api/user/documents/doc%2Falpha%201/download");
  });
});
