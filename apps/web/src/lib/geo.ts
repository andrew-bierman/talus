import type { Bounds, ElevationPoint, LayerRole, LibraryEntry, LngLat, Pack } from "./api";

export type Units = "imperial" | "metric";

export interface Feature {
  type: "Feature";
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}

export interface FeatureCollection {
  type: "FeatureCollection";
  features: Feature[];
}

export const featureCollection = (features: Feature[] = []): FeatureCollection => ({ type: "FeatureCollection", features });

export const feature = (type: string, coordinates: unknown, properties: Record<string, unknown> = {}): Feature => ({
  type: "Feature",
  geometry: { type, coordinates },
  properties,
});

export function bboxPolygon(bounds: Bounds, title = ""): Feature {
  const [w, s, e, n] = bounds;
  return feature("Polygon", [[[w, s], [e, s], [e, n], [w, n], [w, s]]], { title });
}

export function contains(bounds: Bounds, [lon, lat]: LngLat): boolean {
  return lon >= bounds[0] && lon <= bounds[2] && lat >= bounds[1] && lat <= bounds[3];
}

export function intersectsBounds(a: Bounds, b: Bounds): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function boundsCenter([w, s, e, n]: Bounds): LngLat {
  return [(w + e) / 2, (s + n) / 2];
}

export interface QuickRegion {
  id: string;
  label: string;
  basemap: LibraryEntry;
  bounds: Bounds;
  packId: string;
}

export function shortRegionLabel(title: string): string {
  const cleaned = title
    .replace(/\b(basemap|vector|map|archive|offline|pmtiles)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[,·–-]+$/, "")
    .trim();
  if (/san\s+juan/i.test(cleaned)) return "San Juans";
  if (/leadville/i.test(cleaned)) return "Leadville";
  if (/moab/i.test(cleaned)) return "Moab";
  const commaHead = cleaned.split(",")[0]?.split("&")[0]?.trim();
  return commaHead || cleaned || "Region";
}

// Pairs each installed basemap with its best-matching regional search pack (deduplicated by region label).
export function deriveQuickRegions(basemaps: LibraryEntry[], packs: Pack[] | null): QuickRegion[] {
  const regionalPacks = (packs ?? []).filter(pack => pack.id !== "default");
  const prioritized = [...basemaps].sort((a, b) => Number(b.role === "basemap") - Number(a.role === "basemap"));
  const seenLabels = new Set<string>();
  const uniqueBasemaps: LibraryEntry[] = [];
  for (const basemap of prioritized) {
    const key = shortRegionLabel(basemap.title).toLowerCase();
    if (seenLabels.has(key)) continue;
    seenLabels.add(key);
    uniqueBasemaps.push(basemap);
  }
  return uniqueBasemaps.map(basemap => {
    const center = boundsCenter(basemap.bounds);
    const labelKey = shortRegionLabel(basemap.title).toLowerCase();
    const matchedPack =
      regionalPacks.find(pack => pack.id.toLowerCase().includes(labelKey) || pack.name.toLowerCase().includes(labelKey))
      ?? regionalPacks.find(pack => contains(pack.bounds, center) || contains(basemap.bounds, boundsCenter(pack.bounds)))
      ?? regionalPacks.find(pack => intersectsBounds(pack.bounds, basemap.bounds));
    return {
      id: basemap.id,
      label: shortRegionLabel(basemap.title),
      basemap,
      bounds: basemap.bounds,
      packId: matchedPack?.id ?? "",
    };
  });
}

export function extend(bounds: Bounds | null, [lon, lat]: LngLat): Bounds {
  if (!bounds) return [lon, lat, lon, lat];
  return [Math.min(bounds[0], lon), Math.min(bounds[1], lat), Math.max(bounds[2], lon), Math.max(bounds[3], lat)];
}

export function haversineKm(a: LngLat, b: LngLat): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function pathKm(points: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineKm(points[i - 1]!, points[i]!);
  return total;
}

const round5 = (value: number) => Number(value.toFixed(5));

export function normalizeBounds(a: LngLat, b: LngLat): Bounds {
  return [
    round5(Math.max(-180, Math.min(a[0], b[0]))),
    round5(Math.max(-90, Math.min(a[1], b[1]))),
    round5(Math.min(180, Math.max(a[0], b[0]))),
    round5(Math.min(90, Math.max(a[1], b[1]))),
  ];
}

// Spherical WGS84 bounding-box dimensions and area in square kilometers.
export function boundsMetrics([w, s, e, n]: Bounds): { widthKm: number; heightKm: number; areaKm2: number } {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const midLat = (s + n) / 2;
  const widthKm = haversineKm([w, midLat], [e, midLat]);
  const heightKm = haversineKm([(w + e) / 2, s], [(w + e) / 2, n]);
  const areaKm2 = Math.abs(R * R * rad(e - w) * (Math.sin(rad(n)) - Math.sin(rad(s))));
  return { widthKm, heightKm, areaKm2 };
}

export function formatAreaKm2(areaKm2: number): string {
  if (!Number.isFinite(areaKm2) || areaKm2 <= 0) return "0 km²";
  if (areaKm2 < 1) return `${areaKm2.toFixed(2)} km²`;
  if (areaKm2 < 100) return `${areaKm2.toFixed(1)} km²`;
  return `${Math.round(areaKm2).toLocaleString()} km²`;
}

export function formatDistance(km: number, units: Units): string {
  if (units === "imperial") {
    const mi = km * 0.621371;
    return `${mi < 10 ? mi.toFixed(2) : mi.toFixed(1)} mi`;
  }
  return `${km < 10 ? km.toFixed(2) : km.toFixed(1)} km`;
}

export function formatBoxSummary(metrics: { widthKm: number; heightKm: number; areaKm2: number }, units: Units): string {
  if (units === "imperial") {
    const areaMi2 = metrics.areaKm2 * 0.386102;
    const wMi = metrics.widthKm * 0.621371;
    const hMi = metrics.heightKm * 0.621371;
    const areaStr = areaMi2 < 1 ? `${areaMi2.toFixed(2)} mi²` : areaMi2 < 100 ? `${areaMi2.toFixed(1)} mi²` : `${Math.round(areaMi2).toLocaleString()} mi²`;
    return `${areaStr} (${wMi.toFixed(1)} × ${hMi.toFixed(1)} mi)`;
  }
  return `${formatAreaKm2(metrics.areaKm2)} (${metrics.widthKm.toFixed(1)} × ${metrics.heightKm.toFixed(1)} km)`;
}

// Expands a WGS84 box by a ground distance, clamped to valid coordinates.
export function bufferBounds([w, s, e, n]: Bounds, km: number): Bounds {
  const dLat = km / 111.32;
  const dLon = km / (111.32 * Math.max(0.2, Math.cos((((s + n) / 2) * Math.PI) / 180)));
  return [
    round5(Math.max(-180, w - dLon)),
    round5(Math.max(-90, s - dLat)),
    round5(Math.min(180, e + dLon)),
    round5(Math.min(90, n + dLat)),
  ];
}

export function parseLngLat(raw: string, label: string): LngLat {
  const parts = raw.split(",").map(part => part.trim()).filter(Boolean);
  if (parts.length !== 2) throw new Error(`Enter ${label} as "longitude, latitude" or pick it on the map.`);
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    throw new Error(`${label} must be a valid WGS84 longitude, latitude.`);
  }
  return [lon, lat];
}

const axis = (value: number, positive: string, negative: string) =>
  `${Math.abs(value).toFixed(2)}°${value >= 0 ? positive : negative}`;

export function formatBounds(bounds: Bounds | null | undefined): string {
  if (!bounds || bounds.length !== 4) return "";
  return `${axis(bounds[0], "E", "W")}–${axis(bounds[2], "E", "W")} · ${axis(bounds[1], "N", "S")}–${axis(bounds[3], "N", "S")}`;
}

export function formatLngLat([lon, lat]: LngLat, digits = 4): string {
  return `${Math.abs(lat).toFixed(digits)}° ${lat >= 0 ? "N" : "S"}  ${Math.abs(lon).toFixed(digits)}° ${lon >= 0 ? "E" : "W"}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e5) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export function canonicalRole(role: LayerRole | string | undefined, format?: string, title?: string): string {
  switch (role) {
    case "terrain":
    case "contours":
    case "imagery":
    case "land-management":
    case "mvum":
    case "search":
    case "routing":
      return role;
    case "overlay":
      return title && /\bcontours?\b/i.test(title) ? "contours" : "overlay";
    default:
      if (title && /\bcontours?\b/i.test(title)) return "contours";
      return format === "geojson" ? "overlay" : "basemap";
  }
}

export function roleLabel(role: LayerRole | string | undefined, format?: string, title?: string): string {
  switch (canonicalRole(role, format, title)) {
    case "basemap": return "Basemap";
    case "terrain": return "Hillshade";
    case "contours": return "Contours";
    case "imagery": return "Aerial imagery";
    case "land-management": return "Public lands";
    case "mvum": return "USFS MVUM";
    case "search": return "Place search";
    case "routing": return "Routing graph";
    default: return "Overlay";
  }
}

// Strips repeated region prefixes (e.g. "San Juan Mountains & Alpine Loop, CO ") from layer titles
// so narrow popovers and grouped region lists display the distinguishing layer name immediately.
export function conciseLayerTitle(entry: Pick<LibraryEntry, "title" | "role" | "format">, groupTitle?: string): string {
  let rest = entry.title.trim();
  const candidates = [
    groupTitle,
    groupTitle?.split(",")[0],
  ].filter((v): v is string => Boolean(v && v.trim().length >= 3));

  for (const prefix of candidates) {
    const escaped = prefix.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stripped = rest
      .replace(new RegExp(`^${escaped}(?:,\\s*(?:Colorado|Utah|California|Nevada|Arizona|Wyoming|Idaho|Montana|New\\s+Mexico|[A-Za-z]{2}))?\\b\\s*(?:[—–·:-]\\s*)?`, "i"), "")
      .trim();
    if (stripped.length < rest.length) {
      rest = stripped;
      break;
    }
  }

  if (rest === entry.title.trim()) {
    const generic = rest
      .replace(/^(?:San\s+Juan\s+Mountains\s*&\s*Alpine\s+Loop|Moab\s*&\s*Canyonlands\s+Rim|Leadville(?:\s*&\s*Central\s+Rockies)?)(?:,\s*(?:Colorado|Utah|CO|UT))?\b\s*(?:[—–·:-]\s*)?/i, "")
      .trim();
    if (generic.length < rest.length) rest = generic;
  }

  const label = roleLabel(entry.role, entry.format, entry.title);
  if (!rest || /^(?:co|ut|colorado|utah)$/i.test(rest)) {
    return label === "Basemap" ? "Vector Basemap" : label;
  }
  if (/^basemap$/i.test(rest)) return "Vector Basemap";
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

export interface ElevationSummary {
  line: string;
  area: string;
  minM: number;
  maxM: number;
  gainM: number;
}

// Projects an elevation profile into an SVG path for a width × height viewBox.
export function elevationSparkline(profile: ElevationPoint[] | undefined, width = 320, height = 64): ElevationSummary | null {
  const points = (profile ?? []).filter(p => Number.isFinite(p.distanceKm) && Number.isFinite(p.elevationM));
  if (points.length < 2) return null;
  let minM = Infinity;
  let maxM = -Infinity;
  let gainM = 0;
  points.forEach((p, i) => {
    minM = Math.min(minM, p.elevationM);
    maxM = Math.max(maxM, p.elevationM);
    const previous = points[i - 1];
    if (previous && p.elevationM > previous.elevationM) gainM += p.elevationM - previous.elevationM;
  });
  const pad = 4;
  const start = points[0]!.distanceKm;
  const span = Math.max(0.001, points[points.length - 1]!.distanceKm - start);
  const rise = Math.max(10, maxM - minM);
  const line = points
    .map((p, i) => {
      const x = ((p.distanceKm - start) / span) * width;
      const y = height - pad - ((p.elevationM - minM) / rise) * (height - pad * 2);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return { line, area: `${line} L${width},${height} L0,${height} Z`, minM, maxM, gainM };
}
