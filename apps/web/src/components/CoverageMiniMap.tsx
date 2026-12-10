import type { Bounds, CatalogRegion, LibraryEntry } from "../lib/api";
import { cx } from "./ui";

const ROLE_ORDER = ["basemap", "terrain", "imagery", "contours", "land-management", "mvum", "overlay", ""];

// Simplified WGS84 state outlines for Utah and Colorado (lon, lat).
const UTAH_OUTLINE: readonly [number, number][] = [
  [-114.05, 37.0],
  [-109.04, 37.0],
  [-109.04, 41.0],
  [-111.05, 41.0],
  [-111.05, 42.0],
  [-114.05, 42.0],
];

const COLORADO_OUTLINE: readonly [number, number][] = [
  [-109.04, 37.0],
  [-102.04, 37.0],
  [-102.04, 41.0],
  [-109.04, 41.0],
];

// Default framing covers Utah + Colorado with a clean margin for neighboring Four Corners / Wyoming borders.
const DEFAULT_FRAME: Bounds = [-114.7, 36.4, -101.4, 42.6];

function expandFrame(base: Bounds, target: Bounds): Bounds {
  const [tw, ts, te, tn] = target;
  if (![tw, ts, te, tn].every(Number.isFinite)) return base;
  const padLon = 0.6;
  const padLat = 0.45;
  return [
    Math.min(base[0], tw - padLon),
    Math.min(base[1], ts - padLat),
    Math.max(base[2], te + padLon),
    Math.max(base[3], tn + padLat),
  ];
}

export function CoverageMiniMap({ bounds, installed, label, compact, className }: {
  bounds: Bounds;
  installed?: boolean;
  label?: string;
  compact?: boolean;
  className?: string;
}) {
  const width = compact ? 76 : 112;
  const height = compact ? 44 : 64;
  const frame = expandFrame(DEFAULT_FRAME, bounds);
  const lonSpan = Math.max(0.01, frame[2] - frame[0]);
  const latSpan = Math.max(0.01, frame[3] - frame[1]);

  const projectX = (lon: number) => ((lon - frame[0]) / lonSpan) * width;
  const projectY = (lat: number) => ((frame[3] - lat) / latSpan) * height;
  const toPoints = (ring: readonly [number, number][]) =>
    ring.map(([lon, lat]) => `${projectX(lon).toFixed(1)},${projectY(lat).toFixed(1)}`).join(" ");

  const rawX = projectX(bounds[0]);
  const rawY = projectY(bounds[3]);
  const rawW = Math.max(0, projectX(bounds[2]) - rawX);
  const rawH = Math.max(0, projectY(bounds[1]) - rawY);
  const minBox = compact ? 4.5 : 6;
  const boxW = Math.max(minBox, rawW);
  const boxH = Math.max(minBox, rawH);
  const boxX = rawX - (boxW - rawW) / 2;
  const boxY = rawY - (boxH - rawH) / 2;
  const cxPt = boxX + boxW / 2;
  const cyPt = boxY + boxH / 2;

  const utLabelX = projectX(-111.7);
  const utLabelY = projectY(39.3);
  const coLabelX = projectX(-105.55);
  const coLabelY = projectY(39.0);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={label ? `Coverage locator for ${label}` : "Regional coverage locator"}
      className={cx(
        "coverage-minimap shrink-0 overflow-hidden rounded-[10px] bg-panel-2 ring-1 ring-black/5 dark:ring-white/10",
        className,
      )}
    >
      {/* Subtle lat/lon graticule */}
      {[-112, -109, -106, -103].map(lon => {
        const x = projectX(lon);
        return (
          <line
            key={`lon-${lon}`}
            x1={x}
            y1={0}
            x2={x}
            y2={height}
            stroke="var(--line)"
            strokeWidth="0.6"
            strokeDasharray="1.5 1.5"
          />
        );
      })}
      {[38, 40].map(lat => {
        const y = projectY(lat);
        return (
          <line
            key={`lat-${lat}`}
            x1={0}
            y1={y}
            x2={width}
            y2={y}
            stroke="var(--line)"
            strokeWidth="0.6"
            strokeDasharray="1.5 1.5"
          />
        );
      })}

      {/* Utah & Colorado state reference outlines */}
      <polygon
        points={toPoints(UTAH_OUTLINE)}
        fill="var(--panel-solid)"
        fillOpacity="0.65"
        stroke="var(--line-strong)"
        strokeWidth="0.85"
        strokeLinejoin="round"
      />
      <polygon
        points={toPoints(COLORADO_OUTLINE)}
        fill="var(--panel-solid)"
        fillOpacity="0.65"
        stroke="var(--line-strong)"
        strokeWidth="0.85"
        strokeLinejoin="round"
      />

      {!compact && (
        <>
          <text
            x={utLabelX}
            y={utLabelY}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--fg-3)"
            fillOpacity="0.65"
            fontSize="7.5"
            fontWeight="600"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            UT
          </text>
          <text
            x={coLabelX}
            y={coLabelY}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--fg-3)"
            fillOpacity="0.65"
            fontSize="7.5"
            fontWeight="600"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            CO
          </text>
        </>
      )}

      {/* Region bounding box highlight */}
      <rect
        x={boxX}
        y={boxY}
        width={boxW}
        height={boxH}
        rx="1.2"
        fill={installed ? "var(--ok)" : "var(--accent)"}
        fillOpacity={installed ? "0.18" : "0.16"}
        stroke={installed ? "var(--ok)" : "var(--accent)"}
        strokeWidth={compact ? "1.15" : "1.35"}
      />
      <circle
        cx={cxPt}
        cy={cyPt}
        r={compact ? "1.1" : "1.35"}
        fill={installed ? "var(--ok)" : "var(--accent)"}
      />
    </svg>
  );
}

export interface ArchiveRegionGroup {
  id: string;
  title: string;
  subtitle?: string;
  bounds: Bounds;
  totalBytes: number;
  entries: LibraryEntry[];
}

function boundsArea(b: Bounds): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function unionBounds(a: Bounds, b: Bounds): Bounds {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

function boundsContainsCenter(container: Bounds, item: Bounds): boolean {
  const cxLon = (item[0] + item[2]) / 2;
  const cyLat = (item[1] + item[3]) / 2;
  const eps = 0.08;
  return (
    cxLon >= container[0] - eps &&
    cxLon <= container[2] + eps &&
    cyLat >= container[1] - eps &&
    cyLat <= container[3] + eps &&
    boundsArea(item) <= boundsArea(container) * 1.35 + 0.05
  );
}

function deriveFallbackGroupKey(entry: LibraryEntry): { id: string; title: string } {
  const prefixMatch = entry.title
    .replace(/\s*\([^)]*\)\s*$/g, "")
    .replace(/\s+(Vector\s+Basemap|Basemap|Multidirectional\s+Hillshade|Hillshade|Terrain|Contour\s+Lines|Contours|Orthoimagery|Imagery|Public\s+Lands|Surface\s+Management.*|Motor\s+Vehicle\s+Use\s+Map.*|MVUM.*|Overlay)$/i, "")
    .trim();
  if (prefixMatch && prefixMatch.toLowerCase() !== entry.title.toLowerCase() && prefixMatch.length >= 3) {
    const slug = prefixMatch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return { id: `custom-${slug || "region"}`, title: prefixMatch };
  }
  const lonKey = Math.round(((entry.bounds[0] + entry.bounds[2]) / 2) * 2) / 2;
  const latKey = Math.round(((entry.bounds[1] + entry.bounds[3]) / 2) * 2) / 2;
  return {
    id: `cluster-${lonKey.toFixed(1)}-${latKey.toFixed(1)}`,
    title: "Local rig region",
  };
}

export function groupArchivesByRegion(entries: LibraryEntry[], catalog: CatalogRegion[] | null): ArchiveRegionGroup[] {
  if (entries.length === 0) return [];

  const regions = catalog ?? [];
  const groups = new Map<string, ArchiveRegionGroup>();

  for (const entry of entries) {
    const lowerHaystack = `${entry.id} ${entry.title}`.toLowerCase();
    let matchedRegion: CatalogRegion | undefined = regions.find(region => lowerHaystack.includes(region.id.toLowerCase()));

    if (!matchedRegion && regions.length > 0) {
      const containing = regions
        .filter(region => boundsContainsCenter(region.bounds, entry.bounds))
        .sort((a, b) => boundsArea(a.bounds) - boundsArea(b.bounds));
      matchedRegion = containing[0];
    }

    const key = matchedRegion ? matchedRegion.id : deriveFallbackGroupKey(entry).id;
    const title = matchedRegion ? matchedRegion.name : deriveFallbackGroupKey(entry).title;
    const existing = groups.get(key);

    if (existing) {
      existing.entries.push(entry);
      existing.totalBytes += entry.bytes;
      existing.bounds = unionBounds(existing.bounds, entry.bounds);
    } else {
      groups.set(key, {
        id: key,
        title,
        ...(matchedRegion?.subtitle ? { subtitle: matchedRegion.subtitle } : {}),
        bounds: [...entry.bounds] as Bounds,
        totalBytes: entry.bytes,
        entries: [entry],
      });
    }
  }

  const orderedGroups = [...groups.values()];
  for (const group of orderedGroups) {
    group.entries.sort((a, b) => {
      const ra = ROLE_ORDER.indexOf(a.role ?? "");
      const rb = ROLE_ORDER.indexOf(b.role ?? "");
      return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb) || a.title.localeCompare(b.title);
    });
  }

  return orderedGroups.sort((a, b) => b.entries.length - a.entries.length || b.totalBytes - a.totalBytes);
}
