import type { Bounds, CatalogRegion, LibraryEntry } from "@/lib/api";
import { cx } from "@/components/ui/primitives";

const ROLE_ORDER = ["basemap", "terrain", "elevation-dem", "imagery", "contours", "land-management", "mvum", "overlay", ""];
const GRATICULE_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 45, 60];

export function formatHemisphereCoord(value: number, positive: "N" | "E", negative: "S" | "W", digits = 1): string {
  return `${Math.abs(value).toFixed(digits)}°${value >= 0 ? positive : negative}`;
}

function chooseStep(span: number, targetLines: number): number {
  for (const step of GRATICULE_STEPS) {
    if (span / step <= targetLines) return step;
  }
  return 60;
}

function ticksInRange(min: number, max: number, step: number): number[] {
  const start = Math.ceil((min + step * 0.08) / step) * step;
  const end = Math.floor((max - step * 0.08) / step) * step;
  const out: number[] = [];
  for (let val = start; val <= end + 1e-9 && out.length < 8; val += step) {
    out.push(Number(val.toFixed(4)));
  }
  return out;
}

// Computes an adaptive global context frame and graticule centered on any WGS84 [w, s, e, n]
// across all four hemispheres (NW, NE, SW, SE).
export function computeMiniMapFrame(bounds: Bounds, aspect = 1.75): {
  frame: Bounds;
  meridians: number[];
  parallels: number[];
  center: [number, number];
} {
  const valid = bounds.every(Number.isFinite) && bounds[0] <= bounds[2] && bounds[1] <= bounds[3];
  const [bw, bs, be, bn] = valid ? bounds : [-10, -6, 10, 6];
  const midLon = (bw + be) / 2;
  const midLat = (bs + bn) / 2;
  const rawLon = Math.max(0.05, be - bw);
  const rawLat = Math.max(0.05, bn - bs);

  const spanLat = Math.min(160, Math.max(3.6, rawLat * 3.2, (rawLon * 3.0) / aspect));
  const spanLon = Math.min(340, Math.max(6.3, rawLon * 3.0, spanLat * aspect));

  let fw = midLon - spanLon / 2;
  let fe = midLon + spanLon / 2;
  if (fw < -180) {
    fe = Math.min(180, fe - (fw + 180));
    fw = -180;
  } else if (fe > 180) {
    fw = Math.max(-180, fw - (fe - 180));
    fe = 180;
  }

  let fs = midLat - spanLat / 2;
  let fn = midLat + spanLat / 2;
  if (fs < -85) {
    fn = Math.min(85, fn - (fs + 85));
    fs = -85;
  } else if (fn > 85) {
    fs = Math.max(-85, fs - (fn - 85));
    fn = 85;
  }

  return {
    frame: [fw, fs, fe, fn],
    meridians: ticksInRange(fw, fe, chooseStep(fe - fw, 4.4)),
    parallels: ticksInRange(fs, fn, chooseStep(fn - fs, 3.2)),
    center: [midLon, midLat],
  };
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
  const { frame, meridians, parallels, center } = computeMiniMapFrame(bounds, width / height);
  const lonSpan = Math.max(0.01, frame[2] - frame[0]);
  const latSpan = Math.max(0.01, frame[3] - frame[1]);

  const projectX = (lon: number) => ((lon - frame[0]) / lonSpan) * width;
  const projectY = (lat: number) => ((frame[3] - lat) / latSpan) * height;

  const rawX = projectX(bounds[0]);
  const rawY = projectY(bounds[3]);
  const rawW = Math.max(0, projectX(bounds[2]) - rawX);
  const rawH = Math.max(0, projectY(bounds[1]) - rawY);
  const minBox = compact ? 5 : 6.5;
  const boxW = Math.max(minBox, rawW);
  const boxH = Math.max(minBox, rawH);
  const boxX = rawX - (boxW - rawW) / 2;
  const boxY = rawY - (boxH - rawH) / 2;
  const cxPt = boxX + boxW / 2;
  const cyPt = boxY + boxH / 2;
  const stroke = installed ? "var(--ok)" : "var(--accent)";
  const latLabel = formatHemisphereCoord(center[1], "N", "S", 1);
  const lonLabel = formatHemisphereCoord(center[0], "E", "W", 1);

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
      {/* Subtle inner globe card backdrop */}
      <rect x="2.5" y="2.5" width={width - 5} height={height - 5} rx="7" fill="var(--panel-solid)" fillOpacity="0.6" />

      {/* Adaptive global meridian & parallel graticule */}
      {meridians.map(lon => {
        const x = projectX(lon);
        const zero = Math.abs(lon) < 1e-6;
        return (
          <line
            key={`lon-${lon}`}
            x1={x}
            y1={0}
            x2={x}
            y2={height}
            stroke={zero ? "var(--line-strong)" : "var(--line)"}
            strokeWidth={zero ? "0.85" : "0.6"}
            strokeDasharray={zero ? undefined : "1.6 1.6"}
          />
        );
      })}
      {parallels.map(lat => {
        const y = projectY(lat);
        const zero = Math.abs(lat) < 1e-6;
        return (
          <line
            key={`lat-${lat}`}
            x1={0}
            y1={y}
            x2={width}
            y2={y}
            stroke={zero ? "var(--line-strong)" : "var(--line)"}
            strokeWidth={zero ? "0.85" : "0.6"}
            strokeDasharray={zero ? undefined : "1.6 1.6"}
          />
        );
      })}

      {/* Reticle crosshair ticks aligning target box to the local meridian & parallel */}
      <line x1={cxPt} y1={Math.max(3, boxY - 6)} x2={cxPt} y2={boxY} stroke={stroke} strokeOpacity="0.45" strokeWidth="0.8" />
      <line x1={cxPt} y1={boxY + boxH} x2={cxPt} y2={Math.min(height - 3, boxY + boxH + 6)} stroke={stroke} strokeOpacity="0.45" strokeWidth="0.8" />
      <line x1={Math.max(3, boxX - 6)} y1={cyPt} x2={boxX} y2={cyPt} stroke={stroke} strokeOpacity="0.45" strokeWidth="0.8" />
      <line x1={boxX + boxW} y1={cyPt} x2={Math.min(width - 3, boxX + boxW + 6)} y2={cyPt} stroke={stroke} strokeOpacity="0.45" strokeWidth="0.8" />

      {!compact && (
        <>
          <text
            x="5.5"
            y="10.5"
            textAnchor="start"
            fill="var(--fg-2)"
            fontSize="7.5"
            fontWeight="600"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {latLabel}
          </text>
          <text
            x={width - 5.5}
            y={height - 5.5}
            textAnchor="end"
            fill="var(--fg-2)"
            fontSize="7.5"
            fontWeight="600"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {lonLabel}
          </text>
        </>
      )}

      {/* Region bounding box highlight */}
      <rect
        x={boxX}
        y={boxY}
        width={boxW}
        height={boxH}
        rx="1.3"
        fill={stroke}
        fillOpacity={installed ? "0.2" : "0.17"}
        stroke={stroke}
        strokeWidth={compact ? "1.15" : "1.35"}
      />
      <circle cx={cxPt} cy={cyPt} r={compact ? "1.1" : "1.35"} fill={stroke} />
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
