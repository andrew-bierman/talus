// Pure feature-inspector classifier and attribute formatter for BLM/USFS/NPS/State/Private
// surface-management parcels, USFS MVUM roads, 3DEP contours, basemap POIs, and waypoints.
import type { LibraryEntry, LngLat } from "./api";
import { AGENCY_COLORS } from "./cartography";

export type FeatureKind = "land" | "mvum" | "contour" | "waypoint" | "poi";

export interface AgencyBadge {
  code: "BLM" | "USFS" | "NPS" | "State" | "USFW" | "Private";
  label: string;
  color: string;
}

export interface FeatureInspection {
  kind: FeatureKind;
  title: string;
  subtitle?: string;
  lngLat: LngLat;
  agency?: AgencyBadge;
  seasonBadge?: { label: string; seasonal: boolean };
  elevation?: { meters: number; feet: number; formatted: string };
  rows: [string, string][];
  accessNote?: string;
}

const DEFAULT_LAND_NOTE = "Surface-management polygons are dated context, not legal-access permission. Verify easements, posted signs, and closure orders on site.";
const DEFAULT_MVUM_NOTE = "Dated USFS MVUM designation snapshot. Verify current district MVUM open dates, vehicle width/clearance limits, and emergency closures.";

export function detectAgency(raw: string): AgencyBadge | undefined {
  const upper = raw.trim().toUpperCase();
  if (!upper) return undefined;
  if (upper.includes("BLM") || upper.includes("BUREAU OF LAND")) {
    return { code: "BLM", label: "BLM Public Land", color: AGENCY_COLORS.blm };
  }
  const usfs: AgencyBadge = { code: "USFS", label: "U.S. Forest Service", color: AGENCY_COLORS.usfs };
  if (upper.includes("USFS") || upper === "FS" || upper.includes("FOREST SERVICE") || upper.includes("NATIONAL FOREST")) return usfs;
  if (upper.includes("NPS") || upper.includes("NATIONAL PARK") || upper.includes("PARK SERVICE")) {
    return { code: "NPS", label: "National Park Service", color: AGENCY_COLORS.nps };
  }
  if (upper === "STA" || upper === "SLB" || upper === "LOCAL" || /(^|[^A-Z])STATE([^A-Z]|$)/.test(upper) || upper.includes("SITLA")) {
    return { code: "State", label: "State / SITLA Trust Land", color: AGENCY_COLORS.state };
  }
  if (upper.includes("FOREST")) return usfs; // After State, which runs forests of its own.
  if (upper.includes("USFW") || upper.includes("FWS") || upper === "BOR" || upper.includes("USBR") || upper.includes("WILDLIFE")) {
    return { code: "USFW", label: "Fish & Wildlife / Reclamation", color: AGENCY_COLORS.wildlife };
  }
  if (upper === "PRI" || upper === "PVT" || upper.includes("PRIVATE")) {
    return { code: "Private", label: "Private / Non-Federal", color: AGENCY_COLORS.private };
  }
  return undefined;
}

// Parses contour elevation properties in meters or feet and formats both units.
export function parseContourElevation(props: Record<string, unknown>): { meters: number; feet: number; formatted: string } | undefined {
  const pick = (...keys: string[]) => keys.map(k => props[k]).find(v => v !== undefined && v !== null && String(v).trim() !== "");
  const explicitFeet = pick("elev_ft", "ELEV_FT", "feet");
  if (explicitFeet !== undefined) {
    const ft = Number(String(explicitFeet).replace(/,/g, "").replace(/[^\d.-]/g, ""));
    if (Number.isFinite(ft) && ft > 0) {
      const m = ft / 3.28084;
      return { meters: Math.round(m), feet: Math.round(ft), formatted: `${Math.round(ft).toLocaleString()} ft · ${Math.round(m).toLocaleString()} m` };
    }
  }
  const candidate = pick("ele", "elev_m", "ELEV", "elevation", "CONTOUR", "label");
  if (candidate === undefined) return undefined;
  const text = String(candidate).trim();
  const num = Number(text.replace(/,/g, "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const isFeet = /\b(ft|feet)\b|'/i.test(text);
  const meters = isFeet ? num / 3.28084 : num;
  const feet = isFeet ? num : num * 3.28084;
  return {
    meters: Math.round(meters),
    feet: Math.round(feet),
    formatted: `${Math.round(feet).toLocaleString()} ft · ${Math.round(meters).toLocaleString()} m`,
  };
}

export function buildFeatureInspection(
  props: Record<string, unknown>,
  lngLat: LngLat,
  context: { kind?: FeatureKind; entry?: LibraryEntry } = {},
): FeatureInspection {
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const val = props[key];
      if (val !== undefined && val !== null && String(val).trim() !== "") return String(val).trim();
    }
    return undefined;
  };

  if (context.kind === "waypoint") {
    const name = pick("name") ?? "Saved waypoint";
    const notes = pick("notes") ?? "Saved rig waypoint";
    return {
      kind: "waypoint",
      title: name,
      subtitle: "Rig waypoint",
      lngLat,
      rows: [["Notes", notes]],
    };
  }

  const role = context.entry?.role;
  const elev = parseContourElevation(props);
  const kind: FeatureKind = context.kind
    ?? (role === "mvum" || pick("mvum_symbol_name", "highclearancevehicle_datesopen", "passengervehicle_datesopen") ? "mvum"
      : role === "contours" || (elev && !pick("adm_manage", "ADMIN_UNIT_NAME", "LAND_MNGR", "adm_code", "kind")) ? "contour"
      : role === "land-management" || pick("adm_manage", "ADMIN_UNIT_NAME", "LAND_MNGR", "adm_code", "AGENCY", "agbur") ? "land"
      : "poi");

  if (kind === "contour") {
    const isIndex = props.index === 1 || props.index === true || props.INDEX === 1 || (elev !== undefined && elev.meters % 100 === 0);
    return {
      kind: "contour",
      title: elev ? elev.formatted : (pick("label", "name") ?? "Contour line"),
      subtitle: isIndex ? "USGS 3DEP Index Contour" : "USGS 3DEP Intermediate Contour",
      lngLat,
      elevation: elev,
      rows: [
        ...(elev ? [["Elevation", elev.formatted] as [string, string]] : []),
        ...(context.entry?.vintage ? [["Source", context.entry.vintage] as [string, string]] : []),
      ],
    };
  }

  if (kind === "mvum") {
    const routeNum = pick("id", "ID", "route_num", "rte_no", "field_id");
    const routeName = pick("name", "NAME", "route_name");
    const vehicleClass = pick("mvum_symbol_name", "designation", "vehicle_class") ?? "Motorized trail / forest road";
    const seasonRaw = pick("highclearancevehicle_datesopen", "passengervehicle_datesopen", "truck_datesopen", "seasonal", "SEASONAL");
    const seasonalSignal = `${vehicleClass} ${seasonRaw ?? ""}`.toLowerCase();
    const isSeasonal = seasonalSignal.includes("seasonal") || Boolean(seasonRaw && !/^(open|yearlong|year-round|all year|01\/01-12\/31)$/i.test(seasonRaw));
    const district = pick("districtname", "forestname", "FORESTNAME");
    const maint = pick("operationalmaintlevel");

    const title = routeName && routeNum && !routeName.includes(routeNum)
      ? `${routeName} (${routeNum})`
      : routeName || (routeNum ? `USFS Route ${routeNum}` : vehicleClass);

    const rows: [string, string][] = [["Vehicle class", vehicleClass]];
    if (routeNum) rows.push(["Route #", routeNum]);
    rows.push(["Open dates", seasonRaw || (isSeasonal ? "Seasonal — check current MVUM" : "Year-round (verify on current MVUM)")]);
    if (maint) rows.push(["Maintenance", maint]);
    if (district) rows.push(["Ranger district", district]);

    return {
      kind: "mvum",
      title,
      subtitle: context.entry?.title || "USFS Motor Vehicle Use Map",
      lngLat,
      agency: { code: "USFS", label: "USFS MVUM", color: AGENCY_COLORS.usfs },
      seasonBadge: { label: isSeasonal ? "Seasonal" : "Year-round", seasonal: isSeasonal },
      rows,
      accessNote: context.entry?.accessNote || DEFAULT_MVUM_NOTE,
    };
  }

  if (kind === "land") {
    const recorded = ["adm_manage", "LAND_MNGR", "AGENCY", "adm_code", "agbur", "ADMIN_UNIT_NAME"].flatMap(key => pick(key) ?? []);
    const managers = recorded.length ? recorded : [context.entry?.attribution ?? "BLM"];
    const unitName = pick("ADMIN_UNIT_NAME", "unit_name", "UNIT_NM", "SMA_NAME", "name");
    // Field by field, manager first: a unit's name can mention another agency.
    // A manager nobody recognizes stays unbadged rather than passing for BLM.
    const agency = [...managers, unitName ?? ""].map(detectAgency).find(Boolean);
    const managerLabel = agency?.label ?? managers[0]!;
    const rows: [string, string][] = [["Managing agency", managerLabel]];
    if (unitName && unitName !== managerLabel) rows.push(["Unit", unitName]);
    if (context.entry?.vintage) rows.push(["Snapshot", context.entry.vintage]);

    return {
      kind: "land",
      title: unitName || managerLabel,
      subtitle: context.entry?.title || "Public Land Surface Management",
      lngLat,
      agency,
      rows,
      accessNote: context.entry?.accessNote || DEFAULT_LAND_NOTE,
    };
  }

  // Basemap POI / road / place feature
  const poiName = pick("name:en", "name", "ref") ?? "Map feature";
  const category = pick("kind_detail", "kind", "class", "place");
  const rows: [string, string][] = [];
  if (category) rows.push(["Category", category.replaceAll("_", " ")]);
  if (elev) rows.push(["Elevation", elev.formatted]);
  return {
    kind: "poi",
    title: poiName,
    subtitle: category ? category.replaceAll("_", " ") : "Map feature",
    lngLat,
    elevation: elev,
    rows,
  };
}
