import { describe, expect, test } from "bun:test";
import { api, documentURL, isAdvisoryExpired, isJobActive, isJobCompleted, normalizeOperatorJob, type LibraryEntry } from "./api";
import {
  AGENCY_COLORS, agencyColor, agencyFillOpacity, basemapLayers, basemapPaint, demSourceID, demSourceSpec, fieldLayers,
  GLYPH_STACKS, glyphTemplateURL, MVUM_COLORS, MVUM_SEASONAL_FILTER, MVUM_YEARLONG_FILTER,
  overlayOpacityPaint, overlayStyle, PALETTES, selectDemForView,
  TERRAIN_3D_EXAGGERATION, TERRAIN_3D_FALLBACK_PITCH, TERRAIN_3D_PITCH,
} from "./cartography";
import {
  bboxPolygon, boundsMetrics, bufferBounds, canonicalRole, conciseLayerTitle, contains, deriveQuickRegions,
  elevationSparkline, extend, formatAreaKm2, formatBounds, formatBoxSummary, formatBytes, formatDistance,
  formatDuration, haversineKm, intersectsBounds, normalizeBounds, parseBounds, parseLngLat, pathKm, roleLabel,
  shortRegionLabel, shortRegionName,
} from "./geo";
import { buildGPX, buildRouteGPX, parseGPX } from "./gpx";
import { buildFeatureInspection, detectAgency, parseContourElevation } from "./inspector";
import { encodeQR, qrSVGPath, type QRCodeMatrix } from "./qr";

interface MiniNode {
  localName: string;
  namespaceURI: string | null;
  attrs: Record<string, string>;
  children: MiniNode[];
  textContent: string;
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
        const text = cleaned.slice(cursor, match.index);
        if (text && stack.length > 0) stack[stack.length - 1]!.textContent += text;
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
          textContent: "",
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

    const dayGround = PALETTES.day.ground;
    expect(dayGround).toBe("#f5f5f2");
    const nightGround = PALETTES.night.ground;
    expect(nightGround).toBe("#08090c");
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
    expect(fieldLayers().some(layer => layer.id === "route-compare-line")).toBe(true);
  });
});

describe("geo, gpx, and api helpers", () => {
  test("computes WGS84 bounds, corridor buffers, distances, and elevation sparklines across hemispheres", () => {
    const box = extend(extend(null, [168.35, -45.25]), [169.10, -44.80]);
    expect(box).toEqual([168.35, -45.25, 169.10, -44.80]);
    expect(contains(box, [168.72, -45.03])).toBe(true);
    expect(contains(box, [-73.0, -49.3])).toBe(false);

    const buffered = bufferBounds(box, 5);
    expect(buffered[0]).toBeLessThan(168.3);
    expect(buffered[2]).toBeGreaterThan(169.15);
    expect(bboxPolygon(box, "Southern Alps").geometry.type).toBe("Polygon");

    expect(parseLngLat("168.6626, -45.0312", "Start")).toEqual([168.6626, -45.0312]);
    expect(parseLngLat("-72.886, -49.331", "Start")).toEqual([-72.886, -49.331]);
    expect(() => parseLngLat("200, 39", "Start")).toThrow(/valid WGS84/);
    expect(() => parseLngLat("only-one", "Start")).toThrow(/longitude, latitude/);

    // Validate 4-hemisphere WGS84 bounding box parser (NW, NE, SW, SE).
    expect(parseBounds("-124.30, 47.60, -123.30, 48.20")).toEqual([-124.3, 47.6, -123.3, 48.2]);
    expect(parseBounds("6.70, 45.80, 7.05, 46.05")).toEqual([6.7, 45.8, 7.05, 46.05]);
    expect(parseBounds("-73.15, -49.45, -72.75, -49.15")).toEqual([-73.15, -49.45, -72.75, -49.15]);
    expect(parseBounds("168.35, -45.25, 169.10, -44.80")).toEqual([168.35, -45.25, 169.1, -44.8]);
    expect(() => parseBounds("169.10, -45.25, 168.35, -44.80")).toThrow(/west < east/);
    expect(() => parseBounds("168.35, -44.80, 169.10, -45.25")).toThrow(/south < north/);
    expect(() => parseBounds("168.35, -89, 169.10, -44.80")).toThrow(/85/);

    const km = haversineKm([6.865, 45.923], [6.985, 45.954]);
    expect(km).toBeGreaterThan(9.5);
    expect(km).toBeLessThan(10.5);
    expect(pathKm([[6.865, 45.923], [6.985, 45.954]])).toBeCloseTo(km, 5);

    const spark = elevationSparkline([
      { distanceKm: 0, elevationM: 1035 },
      { distanceKm: 5, elevationM: 1441 },
      { distanceKm: 10, elevationM: 1361 },
      { distanceKm: 14.6, elevationM: 1959 },
    ])!;
    expect(spark.minM).toBe(1035);
    expect(spark.maxM).toBe(1959);
    expect(spark.gainM).toBe(406 + 598);
    expect(spark.line.startsWith("M0.0,")).toBe(true);
    expect(spark.area.endsWith("Z")).toBe(true);

    expect(formatBounds([168.35, -45.25, 169.10, -44.80])).toBe("168.35°E–169.10°E · 45.25°S–44.80°S");
    expect(formatBounds([-73.15, -49.45, -72.75, -49.15])).toBe("73.15°W–72.75°W · 49.45°S–49.15°S");
    expect(formatBytes(2_990_379)).toBe("3.0 MB");
    expect(formatDuration(3900)).toBe("1 h 05 min");
  });

  test("round-trips GPX tracks and rejects malformed or out-of-range GPX documents", () => {
    const parser = miniDOMParser();
    const xml = buildGPX("Rees & Dart Traverse", [
      { lon: 168.3825, lat: -44.8412, ele: 1094, time: "2026-11-30T12:00:00Z" },
      { lon: 168.515, lat: -44.7815, ele: 1818, time: "2026-11-30T12:30:00Z" },
    ]);
    expect(xml).toContain("Rees &amp; Dart Traverse");
    const parsed = parseGPX(xml, parser);
    expect(parsed.data.features).toHaveLength(1);
    expect(parsed.data.features[0]?.geometry.type).toBe("LineString");
    expect(parsed.bounds).toEqual([168.3825, -44.8412, 168.515, -44.7815]);
    expect(parsed.telemetry.points).toBe(2);
    expect(parsed.telemetry.distanceKm).toBeCloseTo(pathKm([[168.3825, -44.8412], [168.515, -44.7815]]), 6);
    expect(parsed.telemetry.ascentM).toBe(724);
    expect(parsed.telemetry.descentM).toBe(0);
    expect(parsed.telemetry.durationSeconds).toBe(1800);
    expect(parsed.telemetry.minElevationM).toBe(1094);
    expect(parsed.telemetry.maxElevationM).toBe(1818);
    expect(parsed.telemetry.elevationProfile).toHaveLength(2);

    expect(() => parseGPX(`<gpx><wpt lat="91" lon="0"/></gpx>`, parser)).toThrow(/invalid coordinate/);
    expect(() => parseGPX(`<!DOCTYPE gpx><gpx><wpt lat="-45" lon="168"/></gpx>`, parser)).toThrow(/valid GPX/);
    expect(() => parseGPX(`<gpx><trk></gpx>`, parser)).toThrow(/valid GPX/);
  });

  test("summarizes multi-segment GPX telemetry without bridging gaps or the antimeridian", () => {
    const parser = miniDOMParser();
    const xml = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">
      <trk><trkseg>
        <trkpt lat="-16.8" lon="179.9"><ele>100</ele><time>2026-11-30T12:00:00Z</time></trkpt>
        <trkpt lat="-16.9" lon="-179.9"><ele>160</ele><time>2026-11-30T12:10:00Z</time></trkpt>
      </trkseg><trkseg>
        <trkpt lat="45.0" lon="6.0"><ele>900</ele><time>2026-11-30T13:00:00Z</time></trkpt>
        <trkpt lat="45.1" lon="6.1"><ele>820</ele><time>2026-11-30T13:20:00Z</time></trkpt>
      </trkseg></trk>
      <wpt lat="45.2" lon="6.2"><name>Camp</name></wpt>
    </gpx>`;
    const parsed = parseGPX(xml, parser);
    expect(parsed.data.features.map(f => f.geometry.type)).toEqual(["LineString", "LineString", "Point"]);
    expect(parsed.telemetry.points).toBe(5);
    expect(parsed.telemetry.distanceKm).toBeGreaterThan(20);
    expect(parsed.telemetry.distanceKm).toBeLessThan(60);
    expect(parsed.telemetry.ascentM).toBe(60);
    expect(parsed.telemetry.descentM).toBe(80);
    expect(parsed.telemetry.durationSeconds).toBe(4800);
    expect(parsed.telemetry.minElevationM).toBe(100);
    expect(parsed.telemetry.maxElevationM).toBe(900);
    const unwrapped = parseGPX(`<gpx><trk><trkseg>
      <trkpt lat="-16.8" lon="179.9"/><trkpt lat="-16.9" lon="-179.9"/>
    </trkseg></trk></gpx>`, parser);
    expect(unwrapped.bounds[2] - unwrapped.bounds[0]).toBeLessThan(1);
    expect(unwrapped.telemetry.distanceKm).toBeLessThan(30);

    const flat = parseGPX(`<gpx><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0.01" lon="0.01"/></trkseg></trk></gpx>`, parser);
    expect(flat.telemetry.minElevationM).toBeNull();
    expect(flat.telemetry.maxElevationM).toBeNull();
    expect(flat.telemetry.durationSeconds).toBeNull();
    expect(flat.telemetry.elevationProfile).toEqual([]);
  });

  test("bounds sampled GPX elevation profiles for long imported tracks", () => {
    const parser = miniDOMParser();
    const points = Array.from({ length: 600 }, (_, index) => ({
      lon: 6 + index * 0.001,
      lat: 45 + index * 0.001,
      ele: 1000 + (index % 2 === 0 ? index : -index) * 0.5,
      time: new Date(Date.UTC(2026, 10, 30, 12, 0, index)).toISOString(),
    }));
    const parsed = parseGPX(buildGPX("Long ridge", points), parser);
    expect(parsed.telemetry.points).toBe(600);
    expect(parsed.telemetry.elevationProfile.length).toBeLessThanOrEqual(128);
    expect(parsed.telemetry.elevationProfile.length).toBeGreaterThan(2);
    const first = parsed.telemetry.elevationProfile[0]!;
    const last = parsed.telemetry.elevationProfile[parsed.telemetry.elevationProfile.length - 1]!;
    expect(first.distanceKm).toBe(0);
    expect(first.elevationM).toBe(1000);
    expect(last.elevationM).toBe(points[points.length - 1]!.ele);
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

  test("normalizes drawn BBox rectangles, computes spherical km² areas, and normalizes operator jobs", () => {
    const bounds = normalizeBounds([-106.21, 39.31], [-106.42, 39.18]);
    expect(bounds).toEqual([-106.42, 39.18, -106.21, 39.31]);
    const metrics = boundsMetrics(bounds);
    expect(metrics.widthKm).toBeGreaterThan(17.5);
    expect(metrics.widthKm).toBeLessThan(19.0);
    expect(metrics.heightKm).toBeGreaterThan(14.0);
    expect(metrics.heightKm).toBeLessThan(15.0);
    expect(metrics.areaKm2).toBeGreaterThan(250);
    expect(metrics.areaKm2).toBeLessThan(280);
    expect(formatAreaKm2(metrics.areaKm2)).toMatch(/^\d+ km²$/);
    expect(formatAreaKm2(0.42)).toBe("0.42 km²");

    const fromEnvelope = normalizeOperatorJob({
      job: { id: "job-1", action: "acquire", target: "queenstown-southern-alps-nz", status: "running", progress: 48, detail: "Building Protomaps vector tiles" },
    });
    expect(fromEnvelope.kind).toBe("acquire");
    expect(fromEnvelope.regionId).toBe("queenstown-southern-alps-nz");
    expect(fromEnvelope.progress).toBe(48);
    expect(fromEnvelope.stage).toBe("Building Protomaps vector tiles");
    expect(fromEnvelope.cancelable).toBe(true);
    expect(isJobActive(fromEnvelope.status)).toBe(true);

    const directDone = normalizeOperatorJob({ id: "job-2", kind: "acquire", regionId: "olympic-peninsula-wa", status: "completed", cancelable: false });
    expect(isJobCompleted(directDone.status)).toBe(true);
    expect(directDone.progress).toBe(100);
    expect(directDone.cancelable).toBe(false);
  });

  test("wires deleteLibraryArchive, deletePack, and buildRouting operator API requests with Bearer tokens", async () => {
    const calls: Array<{ url: string; method: string; auth: string; body: string }> = [];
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
      if (url.startsWith("/api/operator/library/") || url.startsWith("/api/operator/packs/")) {
        return new Response(JSON.stringify({ deleted: "ok", freedBytes: 4_194_304 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "job-9", status: "queued", regionId: "queenstown" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const sha = "f".repeat(64);
      const delLib = await api.deleteLibraryArchive(sha, "rig-token-1");
      expect(delLib.freedBytes).toBe(4_194_304);

      const delPack = await api.deletePack("queenstown-pack", "rig-token-1");
      expect(delPack.deleted).toBe("ok");

      await api.acquireCustomRegion(
        { id: "queenstown", title: "Queenstown", bbox: [168.35, -45.25, 169.1, -44.8], buildRouting: true },
        "rig-token-1",
      );

      expect(calls).toEqual([
        { url: `/api/operator/library/${sha}`, method: "DELETE", auth: "Bearer rig-token-1", body: "" },
        { url: "/api/operator/packs/queenstown-pack", method: "DELETE", auth: "Bearer rig-token-1", body: "" },
        {
          url: "/api/operator/regions/acquire",
          method: "POST",
          auth: "Bearer rig-token-1",
          body: JSON.stringify({ id: "queenstown", title: "Queenstown", bbox: [168.35, -45.25, 169.1, -44.8], buildRouting: true }),
        },
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("pairs quick-jump regions to search packs across all four hemispheres, strips generic prefixes, and exports route GPX 1.1", () => {
    expect(shortRegionLabel("Olympic Peninsula, WA Basemap")).toBe("Olympic Peninsula");
    expect(shortRegionName("Chamonix-Mont-Blanc, FR Vector Basemap")).toBe("Chamonix-Mont-Blanc");
    expect(shortRegionLabel("El Chaltén & Fitz Roy, AR")).toBe("El Chaltén");
    expect(shortRegionLabel("Queenstown & Southern Alps, NZ Basemap")).toBe("Queenstown");
    expect(canonicalRole("", "pmtiles")).toBe("basemap");
    expect(canonicalRole("vector", "pmtiles")).toBe("basemap");
    expect(canonicalRole(undefined, "geojson")).toBe("overlay");
    expect(roleLabel("", "pmtiles")).toBe("Basemap");
    expect(conciseLayerTitle({ title: "Olympic Peninsula, WA USGS 3DEP Hillshade", role: "terrain" })).toBe("USGS 3DEP Hillshade");
    expect(conciseLayerTitle({ title: "El Chaltén aerial imagery", role: "" })).toBe("Aerial imagery");
    expect(conciseLayerTitle({ title: "Queenstown & Southern Alps, NZ — Public Conservation Lands", role: "land-management" }, "Queenstown & Southern Alps, NZ")).toBe("Public Conservation Lands");
    expect(conciseLayerTitle({ title: "Chamonix-Mont-Blanc, FR", role: "basemap" }, "Chamonix-Mont-Blanc, FR")).toBe("Vector Basemap");
    expect(canonicalRole("overlay", "pmtiles", "Queenstown & Southern Alps, NZ Contours (20 m)")).toBe("contours");
    expect(canonicalRole("elevation-dem", "pmtiles")).toBe("elevation-dem");
    expect(roleLabel("elevation-dem", "pmtiles")).toBe("Terrain DEM");
    expect(shortRegionLabel("Queenstown & Southern Alps, NZ Elevation DEM")).toBe("Queenstown");
    expect(conciseLayerTitle({ title: "Queenstown & Southern Alps, NZ Elevation DEM", role: "elevation-dem" }, "Queenstown & Southern Alps, NZ")).toBe("Elevation DEM");

    const demSha = "d".repeat(64);
    const qtDem: LibraryEntry = {
      id: demSha,
      sha256: demSha,
      role: "elevation-dem",
      title: "Queenstown & Southern Alps, NZ Elevation DEM",
      source: "https://s3.amazonaws.com/elevation-tiles-prod",
      attribution: "Mapzen Terrarium",
      license: "Public Domain / ODbL",
      bytes: 1_850_000,
      bounds: [168.35, -45.25, 169.10, -44.80],
    };
    expect(demSourceID(qtDem)).toBe(`dem-${demSha}`);
    expect(demSourceSpec(qtDem, "http://127.0.0.1:8090")).toEqual({
      type: "raster-dem",
      url: `pmtiles://http://127.0.0.1:8090/archives/${demSha}`,
      tileSize: 256,
      encoding: "terrarium",
    });
    expect(TERRAIN_3D_EXAGGERATION).toBe(1.35);
    expect(TERRAIN_3D_PITCH).toBe(52);
    expect(TERRAIN_3D_FALLBACK_PITCH).toBe(45);
    expect(selectDemForView([qtDem], [168.50, -45.10, 168.80, -44.95], [168.66, -45.03])).toBe(qtDem);
    expect(selectDemForView([qtDem], [-106.55, 39.13, -106.14, 39.40], [-106.29, 39.25])).toBeNull();

    const nwOlympic: [number, number, number, number] = [-124.30, 47.60, -123.30, 48.20];
    const neChamonix: [number, number, number, number] = [6.70, 45.80, 7.05, 46.05];
    const swChalten: [number, number, number, number] = [-73.15, -49.45, -72.75, -49.15];
    const seQueenstown: [number, number, number, number] = [168.35, -45.25, 169.10, -44.80];

    expect(intersectsBounds(seQueenstown, [168.5, -45.1, 168.9, -44.9])).toBe(true);
    expect(intersectsBounds(nwOlympic, seQueenstown)).toBe(false);
    expect(intersectsBounds(neChamonix, swChalten)).toBe(false);

    const stubEntry = (id: string, title: string, bounds: [number, number, number, number]): LibraryEntry => ({
      id, title, bounds, source: "https://example.org", attribution: "OSM", license: "ODbL-1.0", bytes: 1000, sha256: "0".repeat(64),
    });
    const regions = deriveQuickRegions(
      [
        stubEntry("bm-nw", "Olympic Peninsula, WA", nwOlympic),
        stubEntry("bm-ne", "Chamonix-Mont-Blanc, FR", neChamonix),
        stubEntry("bm-sw", "El Chaltén & Fitz Roy, AR", swChalten),
        stubEntry("bm-se", "Queenstown & Southern Alps, NZ", seQueenstown),
      ],
      [
        { id: "default", name: "Default", bounds: nwOlympic, bytes: 100, placeCount: 10, manifestUrl: "/trip-pack/manifest.json", createdAt: "", signed: false },
        { id: "chamonix-fr", name: "Chamonix Trip Pack", bounds: neChamonix, bytes: 180, placeCount: 410, manifestUrl: "/packs/chamonix-fr/manifest.json", createdAt: "", signed: false },
        { id: "el-chalten-ar", name: "El Chaltén Trip Pack", bounds: swChalten, bytes: 160, placeCount: 225, manifestUrl: "/packs/el-chalten-ar/manifest.json", createdAt: "", signed: false },
        { id: "queenstown-nz", name: "Queenstown Trip Pack", bounds: seQueenstown, bytes: 200, placeCount: 890, manifestUrl: "/packs/queenstown-nz/manifest.json", createdAt: "", signed: false },
      ],
    );
    expect(regions.map(r => [r.label, r.packId])).toEqual([
      ["Olympic Peninsula", ""],
      ["Chamonix-Mont-Blanc", "chamonix-fr"],
      ["El Chaltén", "el-chalten-ar"],
      ["Queenstown", "queenstown-nz"],
    ]);

    expect(formatDistance(14.6, "imperial")).toBe("9.07 mi");
    expect(formatDistance(14.6, "metric")).toBe("14.6 km");
    expect(formatBoxSummary({ widthKm: 10, heightKm: 10, areaKm2: 100 }, "imperial")).toContain("mi²");
    expect(formatBoxSummary({ widthKm: 10, heightKm: 10, areaKm2: 100 }, "metric")).toContain("km²");

    const parser = miniDOMParser();
    const routeXML = buildRouteGPX({
      costing: "overland_4x4",
      profileNote: "4x4 unpaved",
      geometry: { type: "LineString", coordinates: [[168.6626, -45.0312], [168.745, -45.018], [168.825, -44.9815]] },
      bounds: [168.6626, -45.0312, 168.825, -44.9815],
      distanceKm: 14.6,
      durationSeconds: 2340,
      maneuvers: null,
      elevationProfile: [
        { distanceKm: 0, elevationM: 310 },
        { distanceKm: 7.3, elevationM: 790 },
        { distanceKm: 14.6, elevationM: 1218 },
      ],
      withinMapBounds: true,
      disclaimer: "Verify local access designations.",
    }, "Skippers Canyon 4x4");
    expect(routeXML).toContain("Skippers Canyon 4x4");
    expect(routeXML).toContain("<ele>1218.0</ele>");
    const reparsed = parseGPX(routeXML, parser);
    expect(reparsed.data.features.map(f => f.geometry.type)).toEqual(["LineString", "Point", "Point"]);
  });
});

describe("feature inspector", () => {
  test("classifies BLM/USFS parcels, seasonal MVUM roads, and dual-unit 3DEP contours", () => {
    expect(detectAgency("BLM")?.code).toBe("BLM");
    expect(detectAgency("USFS - Olympic National Forest")?.code).toBe("USFS");
    expect(detectAgency("State Trust")?.code).toBe("State");
    expect(detectAgency("PVT")?.code).toBe("Private");

    const land = buildFeatureInspection(
      { ADMIN_UNIT_NAME: "BLM Pacific Northwest Field Office", adm_code: "BLM" },
      [-123.8412, 47.8421],
      { entry: { id: "1", title: "BLM Surface Management", role: "land-management", vintage: "2026 BLM SMA", source: "https://gis.blm.gov", attribution: "BLM", license: "Public Domain", bytes: 100, sha256: "0".repeat(64), bounds: [-124.3, 47.6, -123.3, 48.2] } },
    );
    expect(land.kind).toBe("land");
    expect(land.agency?.code).toBe("BLM");
    expect(land.accessNote).toMatch(/dated context|legal-access/i);

    const mvum = buildFeatureInspection(
      { ID: "2918", name: "Obstruction Point Road", mvum_symbol_name: "Roads Open to High Clearance Vehicles, Seasonal", highclearancevehicle_datesopen: "07/01-10/15", districtname: "Hood Canal RD" },
      [-123.412, 47.929],
      { entry: { id: "2", title: "USFS MVUM", role: "mvum", source: "https://apps.fs.usda.gov", attribution: "USFS", license: "Public Domain", bytes: 100, sha256: "0".repeat(64), bounds: [-124.3, 47.6, -123.3, 48.2] } },
    );
    expect(mvum.kind).toBe("mvum");
    expect(mvum.agency?.code).toBe("USFS");
    expect(mvum.seasonBadge).toEqual({ label: "Seasonal", seasonal: true });
    expect(mvum.rows.some(([k, v]) => k === "Open dates" && v === "07/01-10/15")).toBe(true);
    expect(mvum.accessNote).toMatch(/MVUM/);

    const metricElev = parseContourElevation({ ele: 3200 })!;
    expect(metricElev.meters).toBe(3200);
    expect(metricElev.feet).toBe(10499);
    expect(metricElev.formatted).toBe("10,499 ft · 3,200 m");

    const imperialElev = parseContourElevation({ label: "10,400 ft" })!;
    expect(imperialElev.feet).toBe(10400);
    expect(imperialElev.meters).toBe(3170);

    const contour = buildFeatureInspection({ ele: 3300, index: 1 }, [-106.3, 39.25], { kind: "contour" });
    expect(contour.kind).toBe("contour");
    expect(contour.subtitle).toContain("Index Contour");
    expect(contour.title).toBe("10,827 ft · 3,300 m");
  });
});

// Independent ISO/IEC 18004 verifier + Byte-mode decoder to prove encodeQR produces
// authentic scannable QR symbols with valid BCH format info and zero RS syndromes.
function verifyAndDecodeQR(qr: QRCodeMatrix): string {
  const { size, version, modules } = qr;
  expect(size).toBe(17 + version * 4);
  expect(modules[size - 8]?.[8]).toBe(true); // Fixed dark module

  // Verify all three 7x7 finder outer rings & 3x3 cores.
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        expect(modules[top + r]?.[left + c]).toBe(expected);
      }
    }
  }

  // Extract both 15-bit format copies and verify they match + have 0 BCH (15,5) remainder.
  const b = (r: number, c: number) => (modules[r]![c] ? 1 : 0);
  let copy1 = 0;
  const coords1: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8],
    [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (const [r, c] of coords1) copy1 = (copy1 << 1) | b(r, c);

  let copy2 = 0;
  for (let i = 14; i >= 8; i--) copy2 = (copy2 << 1) | b(size - 15 + i, 8);
  for (let i = 7; i >= 0; i--) copy2 = (copy2 << 1) | b(8, size - 1 - i);
  expect(copy1).toBe(copy2);

  const unmaskedFmt = copy1 ^ 0x5412;
  let bchRem = unmaskedFmt;
  for (let i = 14; i >= 10; i--) {
    if ((bchRem >>> i) & 1) bchRem ^= 0x537 << (i - 10);
  }
  expect(bchRem).toBe(0);
  const eccBits = (unmaskedFmt >>> 13) & 0b11;
  const mask = (unmaskedFmt >>> 10) & 0b111;
  expect(eccBits).toBe(0b01); // Level L
  expect(mask).toBe(qr.mask);

  // Build function-module map to read data codewords in zig-zag order.
  const alignTable: readonly (readonly number[])[] = [
    [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42],
    [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66],
  ];
  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const mark = (r: number, c: number) => {
    if (r >= 0 && c >= 0 && r < size && c < size) isFunc[r]![c] = true;
  };
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(top + r, left + c);
  }
  for (let i = 8; i < size - 8; i++) {
    mark(6, i);
    mark(i, 6);
  }
  for (const r of alignTable[version - 1]!) {
    for (const c of alignTable[version - 1]!) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(r + dr, c + dc);
    }
  }
  for (const [r, c] of coords1) mark(r, c);
  for (let i = 0; i < 8; i++) mark(8, size - 1 - i);
  for (let i = 8; i < 15; i++) mark(size - 15 + i, 8);
  mark(size - 8, 8);
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const d = (i % 3) + size - 11;
      mark(d, a);
      mark(a, d);
    }
  }

  const maskFn = (r: number, c: number) => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  };

  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx <= 1; dx++) {
        const c = right - dx;
        if (isFunc[r]![c]) continue;
        const unmasked = modules[r]![c]! !== maskFn(r, c);
        bits.push(unmasked ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const codewords: number[] = [];
  for (let i = 0; i + 7 < bits.length; i += 8) {
    let byte = 0;
    for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[i + k]!;
    codewords.push(byte);
  }

  // De-interleave blocks & check GF(256) Reed-Solomon syndromes S_0..S_{ec-1} == 0.
  const blockSpecs: readonly [number, number, number, number, number, number][] = [
    [26, 7, 1, 19, 0, 0], [44, 10, 1, 34, 0, 0], [70, 15, 1, 55, 0, 0], [100, 20, 1, 80, 0, 0],
    [134, 26, 1, 108, 0, 0], [172, 18, 2, 68, 0, 0], [196, 20, 2, 78, 0, 0], [242, 24, 2, 97, 0, 0],
    [292, 30, 2, 116, 0, 0], [346, 18, 2, 68, 2, 69], [404, 20, 4, 81, 0, 0], [466, 24, 2, 92, 2, 93],
    [532, 26, 4, 107, 0, 0], [581, 30, 3, 115, 1, 116],
  ];
  const [, ecLen, g1, d1, g2, d2] = blockSpecs[version - 1]!;
  const totalBlocks = g1 + g2;
  const dataBlocks = Array.from({ length: totalBlocks }, (_, idx) => new Uint8Array(idx < g1 ? d1 : d2));
  const ecBlocks = Array.from({ length: totalBlocks }, () => new Uint8Array(ecLen));
  let ptr = 0;
  for (let col = 0; col < Math.max(d1, d2); col++) {
    for (let bIdx = 0; bIdx < totalBlocks; bIdx++) {
      if (col < dataBlocks[bIdx]!.length) dataBlocks[bIdx]![col] = codewords[ptr++]!;
    }
  }
  for (let col = 0; col < ecLen; col++) {
    for (let bIdx = 0; bIdx < totalBlocks; bIdx++) ecBlocks[bIdx]![col] = codewords[ptr++]!;
  }

  // GF(256) syndrome check for every block: polynomial evaluated at α^i must equal 0.
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    exp[i + 255] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  const mul = (u: number, v: number) => (u === 0 || v === 0 ? 0 : exp[log[u]! + log[v]!]!);
  for (let bIdx = 0; bIdx < totalBlocks; bIdx++) {
    const full = [...dataBlocks[bIdx]!, ...ecBlocks[bIdx]!];
    for (let i = 0; i < ecLen; i++) {
      let syn = 0;
      const root = exp[i]!;
      for (const coeff of full) syn = mul(syn, root) ^ coeff;
      expect(syn).toBe(0);
    }
  }

  // Concatenate data codewords and decode Byte-mode stream.
  const streamBits: number[] = [];
  for (const block of dataBlocks) {
    for (const byte of block) {
      for (let k = 7; k >= 0; k--) streamBits.push((byte >>> k) & 1);
    }
  }
  const readBits = (offset: number, len: number) => {
    let val = 0;
    for (let i = 0; i < len; i++) val = (val << 1) | streamBits[offset + i]!;
    return val;
  };
  expect(readBits(0, 4)).toBe(0b0100);
  const countWidth = version <= 9 ? 8 : 16;
  const charCount = readBits(4, countWidth);
  const out = new Uint8Array(charCount);
  for (let i = 0; i < charCount; i++) out[i] = readBits(4 + countWidth + i * 8, 8);
  return new TextDecoder().decode(out);
}

describe("offline SVG QR encoder", () => {
  test("encodes and round-trips short, LAN, manifest, and multi-block URLs with valid RS parity", () => {
    const samples = [
      "http://talus.local:8090/",
      "http://192.168.4.1:8090/packs/queenstown-southern-alps-pack/manifest.json",
      "http://10.42.0.1:8095/packs/chamonix-mont-blanc-weekend/manifest.json?offline=1",
      `http://talus.local:8090/packs/${"global-alpine-overland-corridor-".repeat(8)}/manifest.json`, // Version 10+ (2-group interleaving + 16-bit count)
    ];

    for (const url of samples) {
      const matrix = encodeQR(url);
      expect(verifyAndDecodeQR(matrix)).toBe(url);
      const svg = qrSVGPath(matrix, 3);
      expect(svg.viewBox).toBe(`0 0 ${matrix.size + 6} ${matrix.size + 6}`);
      expect(svg.path.startsWith("M")).toBe(true);
      expect(svg.path.includes("z")).toBe(true);
    }

    expect(() => encodeQR("   ")).toThrow(/empty/);
    expect(() => encodeQR("x".repeat(500))).toThrow(/too long/);
  });
});
