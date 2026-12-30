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
    .replace(/\s*\([^)]*\)\s*$/g, "")
    .replace(/\b(?:vector|topo|topographic|basemap|multidirectional|hillshade|elevation(?:\s+dem)?|terrarium(?:\s+dem)?|dem|terrain|contour\s+lines|contours?|aerial|orthoimagery|imagery|public\s+lands|surface\s+management|motor\s+vehicle\s+use(?:\s+map|\s+roads)?|mvum|roads|overlay|trip\s+pack|pack|map|archive|offline|pmtiles)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[,·–—:-]+$/, "")
    .trim();
  const head = cleaned.split(/\s*(?:,|&|—|–|·|\/)\s*/)[0]?.trim();
  return head || cleaned || "Region";
}

export const shortRegionName = shortRegionLabel;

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

const DEG_TO_RAD = Math.PI / 180;

export function haversineKm(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLon = Math.sin(dLon * 0.5);
  const h = sinLat * sinLat + Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * sinLon * sinLon;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function pathKm(points: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineKm(points[i - 1]!, points[i]!);
  return total;
}

// Initial true (compass) bearing from a to b in degrees, 0 = north, clockwise, [0, 360).
export function bearingDeg(a: LngLat, b: LngLat): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLon = rad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS_POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;

export function formatBearing(deg: number): string {
  const normalized = ((Math.round(deg) % 360) + 360) % 360;
  const point = COMPASS_POINTS[Math.round(normalized / 22.5) % 16]!;
  return `${String(normalized).padStart(3, "0")}° ${point}`;
}

export interface PathDistanceIndex {
  readonly points: readonly LngLat[];
  readonly cumulativeKm: Float64Array;
  readonly totalKm: number;
}

// Precomputes cumulative Haversine distances once so repeated elevation/map
// scrubbing samples positions in O(log N) with zero trigonometry per frame.
export function preparePathIndex(points: readonly LngLat[]): PathDistanceIndex {
  const cumulativeKm = new Float64Array(points.length);
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineKm(points[i - 1]!, points[i]!);
    cumulativeKm[i] = total;
  }
  return { points, cumulativeKm, totalKm: total };
}

// Samples the ground point at `km` along a pre-indexed polyline in O(log N).
export function samplePathAtKm(index: PathDistanceIndex, km: number): LngLat | null {
  const { points, cumulativeKm, totalKm } = index;
  const n = points.length;
  if (n === 0) return null;
  if (n === 1 || km <= 0) return points[0]!;
  if (km > totalKm || totalKm <= 0) return points[n - 1]!;

  // Lower bound: first i in [1, n - 1] with cumulativeKm[i] >= km.
  let lo = 1;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cumulativeKm[mid]! < km) lo = mid + 1;
    else hi = mid;
  }
  const toDist = cumulativeKm[lo]!;
  const fromDist = cumulativeKm[lo - 1]!;
  const leg = toDist - fromDist;
  if (leg <= 0) return points[lo]!;
  const from = points[lo - 1]!;
  const to = points[lo]!;
  const t = (km - fromDist) / leg;
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
}

// Point at a ground distance along a polyline, clamped to its endpoints.
export function pointAlongPath(points: LngLat[], km: number): LngLat | null {
  const first = points[0];
  if (!first) return null;
  if (km <= 0) return first;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!;
    const to = points[i]!;
    const leg = haversineKm(from, to);
    if (walked + leg >= km && leg > 0) {
      const t = (km - walked) / leg;
      return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    }
    walked += leg;
  }
  return points[points.length - 1] ?? first;
}

const round5 = (value: number) => Number(value.toFixed(5));

// MapLibre keeps counting past ±180 when the map is panned across the
// antimeridian, but the appliance only accepts canonical WGS84 longitudes.
export function wrapLng(lng: number): number {
  return lng >= -180 && lng <= 180 ? lng : ((((lng + 180) % 360) + 360) % 360) - 180;
}

// Clamps a box to valid WGS84 after moving it to the world copy its center is in.
export function canonicalBounds([w, s, e, n]: Bounds): Bounds {
  const south = Math.max(-90, s);
  const north = Math.min(90, n);
  if (e - w >= 360) return [-180, south, 180, north];
  const center = (w + e) / 2;
  const shift = wrapLng(center) - center;
  return [Math.max(-180, w + shift), south, Math.min(180, e + shift), north];
}

// Keeps consecutive points within half a world of each other so a line that
// crosses the antimeridian is not drawn the long way around the globe.
export function unwrapPath(points: LngLat[]): LngLat[] {
  let previous: number | null = null;
  return points.map(([lon, lat]) => {
    const next: number = previous === null ? lon : lon - Math.round((lon - previous) / 360) * 360;
    previous = next;
    return [next, lat];
  });
}

export function normalizeBounds(a: LngLat, b: LngLat): Bounds {
  const [w, s, e, n] = canonicalBounds([
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
  ]);
  return [round5(w), round5(s), round5(e), round5(n)];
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

export function formatElevation(meters: number, units: Units): string {
  return units === "imperial"
    ? `${Math.round(meters * 3.28084).toLocaleString()} ft`
    : `${Math.round(meters).toLocaleString()} m`;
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

export function parseBounds(raw: string): Bounds {
  const parts = raw.split(/[\s,]+/).map(part => part.trim()).filter(Boolean);
  if (parts.length !== 4) throw new Error('Enter bounds as "west, south, east, north".');
  const [w, s, e, n] = parts.map(Number) as [number, number, number, number];
  if (![w, s, e, n].every(Number.isFinite) || w < -180 || e > 180 || w >= e || s < -85 || n > 85 || s >= n) {
    throw new Error("Bounds must satisfy -180 <= west < east <= 180 and -85 <= south < north <= 85.");
  }
  return [round5(w), round5(s), round5(e), round5(n)];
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
    case "elevation-dem":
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
      if (title && /\belevation[\s-]*dem\b/i.test(title)) return "elevation-dem";
      if (title && /\bcontours?\b/i.test(title)) return "contours";
      return format === "geojson" ? "overlay" : "basemap";
  }
}

export function roleLabel(role: LayerRole | string | undefined, format?: string, title?: string): string {
  switch (canonicalRole(role, format, title)) {
    case "basemap": return "Basemap";
    case "terrain": return "Hillshade";
    case "elevation-dem": return "Terrain DEM";
    case "contours": return "Contours";
    case "imagery": return "Aerial imagery";
    case "land-management": return "Public lands";
    case "mvum": return "USFS MVUM";
    case "search": return "Place search";
    case "routing": return "Routing graph";
    default: return "Overlay";
  }
}

// Strips repeated region prefixes from layer titles generically across any region worldwide
// so narrow popovers and grouped region lists display the distinguishing layer name immediately.
export function conciseLayerTitle(entry: Pick<LibraryEntry, "title" | "role" | "format">, groupTitle?: string): string {
  let rest = entry.title.trim();
  const candidates = [
    groupTitle,
    groupTitle?.split(",")[0],
    groupTitle ? shortRegionLabel(groupTitle) : undefined,
  ].filter((v): v is string => Boolean(v && v.trim().length >= 2));

  for (const prefix of candidates) {
    const escaped = prefix.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stripped = rest
      .replace(new RegExp(`^${escaped}(?:,\\s*[A-Za-z][A-Za-z\\s]{1,22})?\\b\\s*(?:[—–·:-]\\s*)?`, "i"), "")
      .trim();
    if (stripped.length < rest.length) {
      rest = stripped;
      break;
    }
  }

  if (rest === entry.title.trim()) {
    const delimited = rest.match(/^[^—–·:]{2,56}\s*(?:—|–|·|:)\s*(.+)$/);
    const coded = !delimited ? rest.match(/^[^,]{2,52},\s*[A-Z]{2,3}\b\s*(?:[—–·:-]\s*)?(.+)$/) : null;
    const phrased = !delimited && !coded
      ? rest.match(/^.+?\s+((?:USGS|BLM|USFS|LINZ|IGN|OSM|Protomaps|Vector\s+Basemap|Aerial|Orthoimagery|Multidirectional|Terrarium|Elevation(?:\s+DEM)?|Hillshade|Terrain|Contours?|Public\s+Lands|Surface\s+Management|Motor\s+Vehicle)\b.*)$/i)
      : null;
    const hit = delimited?.[1] ?? coded?.[1] ?? phrased?.[1];
    if (hit) rest = hit.trim();
  }

  const label = roleLabel(entry.role, entry.format, entry.title);
  if (!rest || /^[A-Z]{2,3}$/.test(rest)) {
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

// Total ascent and descent in meters from a distance-ordered elevation profile.
export function elevationClimb(profile: ElevationPoint[] | undefined): { ascentM: number; descentM: number } {
  let ascentM = 0;
  let descentM = 0;
  const points = (profile ?? []).filter(p => Number.isFinite(p.elevationM));
  for (let i = 1; i < points.length; i++) {
    const delta = points[i]!.elevationM - points[i - 1]!.elevationM;
    if (delta > 0) ascentM += delta;
    else descentM -= delta;
  }
  return { ascentM, descentM };
}

export interface PreparedElevationProfile {
  readonly distancesKm: Float64Array;
  readonly elevationsM: Float64Array;
  readonly length: number;
}

export interface ElevationSample {
  elevationM: number;
  gradePct: number | null;
}

// Filters finite elevation samples into typed arrays once per route so
// interactive profile scrubbing needs zero allocations and runs in O(log M).
export function prepareElevationProfile(profile: ElevationPoint[] | undefined): PreparedElevationProfile | null {
  if (!profile || profile.length === 0) return null;
  let count = 0;
  for (let i = 0; i < profile.length; i++) {
    const pt = profile[i]!;
    if (Number.isFinite(pt.distanceKm) && Number.isFinite(pt.elevationM)) count++;
  }
  if (count === 0) return null;
  const distancesKm = new Float64Array(count);
  const elevationsM = new Float64Array(count);
  let out = 0;
  for (let i = 0; i < profile.length; i++) {
    const pt = profile[i]!;
    if (Number.isFinite(pt.distanceKm) && Number.isFinite(pt.elevationM)) {
      distancesKm[out] = pt.distanceKm;
      elevationsM[out] = pt.elevationM;
      out++;
    }
  }
  return { distancesKm, elevationsM, length: count };
}

// Binary-searches a prepared elevation profile for both interpolated elevation
// and segment grade in a single O(log M) pass.
export function sampleElevationAtKm(prepared: PreparedElevationProfile | null, km: number): ElevationSample | null {
  if (!prepared || prepared.length === 0) return null;
  const { distancesKm, elevationsM, length } = prepared;
  if (length === 1) {
    return { elevationM: elevationsM[0]!, gradePct: null };
  }

  let segEnd: number;
  let elevationM: number;
  if (km <= distancesKm[0]!) {
    segEnd = 1;
    elevationM = elevationsM[0]!;
  } else if (km >= distancesKm[length - 1]!) {
    segEnd = length - 1;
    elevationM = elevationsM[length - 1]!;
  } else {
    let lo = 1;
    let hi = length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (distancesKm[mid]! < km) lo = mid + 1;
      else hi = mid;
    }
    segEnd = lo;
    const fromDist = distancesKm[segEnd - 1]!;
    const toDist = distancesKm[segEnd]!;
    const span = toDist - fromDist;
    const fromElev = elevationsM[segEnd - 1]!;
    const toElev = elevationsM[segEnd]!;
    elevationM = span > 0 ? fromElev + ((toElev - fromElev) * (km - fromDist)) / span : toElev;
  }

  const distM = (distancesKm[segEnd]! - distancesKm[segEnd - 1]!) * 1000;
  const gradePct = Number.isFinite(distM) && distM > 0
    ? ((elevationsM[segEnd]! - elevationsM[segEnd - 1]!) / distM) * 100
    : null;
  return { elevationM, gradePct };
}

// Linear-interpolated elevation at a distance along the route, or null outside the profile.
export function elevationAtKm(profile: ElevationPoint[] | undefined, km: number): number | null {
  const sample = sampleElevationAtKm(prepareElevationProfile(profile), km);
  return sample ? sample.elevationM : null;
}

// Grade in percent at a distance along the route, using the segment that
// contains it. Clamped to the first or last segment outside the profile.
export function elevationGradeAtKm(profile: ElevationPoint[] | undefined, km: number): number | null {
  const sample = sampleElevationAtKm(prepareElevationProfile(profile), km);
  return sample ? sample.gradePct : null;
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
