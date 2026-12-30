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

const BLM_BADGE: AgencyBadge = { code: "BLM", label: "BLM Public Land", color: AGENCY_COLORS.blm };
const USFS_BADGE: AgencyBadge = { code: "USFS", label: "U.S. Forest Service", color: AGENCY_COLORS.usfs };
const USFS_MVUM_BADGE: AgencyBadge = { code: "USFS", label: "USFS MVUM", color: AGENCY_COLORS.usfs };
const NPS_BADGE: AgencyBadge = { code: "NPS", label: "National Park Service", color: AGENCY_COLORS.nps };
const STATE_BADGE: AgencyBadge = { code: "State", label: "State / SITLA Trust Land", color: AGENCY_COLORS.state };
const USFW_BADGE: AgencyBadge = { code: "USFW", label: "Fish & Wildlife / Reclamation", color: AGENCY_COLORS.wildlife };
const PRIVATE_BADGE: AgencyBadge = { code: "Private", label: "Private / Non-Federal", color: AGENCY_COLORS.private };

const STATE_WORD_RE = /(^|[^A-Z])STATE([^A-Z]|$)/;
const NON_NUMERIC_RE = /[^\d.-]/g;
const FEET_UNIT_RE = /\b(ft|feet)\b|'/i;
const YEAR_ROUND_RE = /^(open|yearlong|year-round|all year|01\/01-12\/31)$/i;
const INT_FORMAT = new Intl.NumberFormat();

const FEET_KEYS = ["elev_ft", "ELEV_FT", "feet"] as const;
const ELEV_KEYS = ["ele", "elev_m", "ELEV", "elevation", "CONTOUR", "label"] as const;
const MVUM_DETECT_KEYS = ["mvum_symbol_name", "highclearancevehicle_datesopen", "passengervehicle_datesopen"] as const;
const NON_CONTOUR_KEYS = ["adm_manage", "ADMIN_UNIT_NAME", "LAND_MNGR", "adm_code", "kind"] as const;
const LAND_DETECT_KEYS = ["adm_manage", "ADMIN_UNIT_NAME", "LAND_MNGR", "adm_code", "AGENCY", "agbur"] as const;
const LAND_MANAGER_KEYS = ["adm_manage", "LAND_MNGR", "AGENCY", "adm_code", "agbur", "ADMIN_UNIT_NAME"] as const;
const LAND_UNIT_KEYS = ["ADMIN_UNIT_NAME", "unit_name", "UNIT_NM", "SMA_NAME", "name"] as const;
const CONTOUR_LABEL_KEYS = ["label", "name"] as const;
const MVUM_ROUTE_NUM_KEYS = ["id", "ID", "route_num", "rte_no", "field_id"] as const;
const MVUM_ROUTE_NAME_KEYS = ["name", "NAME", "route_name"] as const;
const MVUM_VEHICLE_CLASS_KEYS = ["mvum_symbol_name", "designation", "vehicle_class"] as const;
const MVUM_SEASON_KEYS = ["highclearancevehicle_datesopen", "passengervehicle_datesopen", "truck_datesopen", "seasonal", "SEASONAL"] as const;
const MVUM_DISTRICT_KEYS = ["districtname", "forestname", "FORESTNAME"] as const;
const POI_NAME_KEYS = ["name:en", "name", "ref"] as const;
const POI_CATEGORY_KEYS = ["kind_detail", "kind", "class", "place"] as const;

function pickTrimmed(props: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (let i = 0; i < keys.length; i++) {
    const val = props[keys[i]!];
    if (val === undefined || val === null) continue;
    const text = typeof val === "string" ? val.trim() : String(val).trim();
    if (text !== "") return text;
  }
  return undefined;
}

function pickSingleTrimmed(props: Record<string, unknown>, key: string): string | undefined {
  const val = props[key];
  if (val === undefined || val === null) return undefined;
  const text = typeof val === "string" ? val.trim() : String(val).trim();
  return text !== "" ? text : undefined;
}

export function detectAgency(raw: string): AgencyBadge | undefined {
  const upper = raw.trim().toUpperCase();
  if (!upper) return undefined;
  if (upper.includes("BLM") || upper.includes("BUREAU OF LAND")) return BLM_BADGE;
  if (upper.includes("USFS") || upper === "FS" || upper.includes("FOREST SERVICE") || upper.includes("NATIONAL FOREST")) return USFS_BADGE;
  if (upper.includes("NPS") || upper.includes("NATIONAL PARK") || upper.includes("PARK SERVICE")) return NPS_BADGE;
  if (upper === "STA" || upper === "SLB" || upper === "LOCAL" || STATE_WORD_RE.test(upper) || upper.includes("SITLA")) {
    return STATE_BADGE;
  }
  if (upper.includes("FOREST")) return USFS_BADGE; // After State, which runs forests of its own.
  if (upper.includes("USFW") || upper.includes("FWS") || upper === "BOR" || upper.includes("USBR") || upper.includes("WILDLIFE")) {
    return USFW_BADGE;
  }
  if (upper === "PRI" || upper === "PVT" || upper.includes("PRIVATE")) return PRIVATE_BADGE;
  return undefined;
}

// Parses contour elevation properties in meters or feet and formats both units.
export function parseContourElevation(props: Record<string, unknown>): { meters: number; feet: number; formatted: string } | undefined {
  const explicitFeet = pickTrimmed(props, FEET_KEYS);
  if (explicitFeet !== undefined) {
    const ft = Number(explicitFeet.replace(NON_NUMERIC_RE, ""));
    if (Number.isFinite(ft) && ft > 0) {
      const m = ft / 3.28084;
      const roundedFt = Math.round(ft);
      const roundedM = Math.round(m);
      return { meters: roundedM, feet: roundedFt, formatted: `${INT_FORMAT.format(roundedFt)} ft · ${INT_FORMAT.format(roundedM)} m` };
    }
  }
  const text = pickTrimmed(props, ELEV_KEYS);
  if (text === undefined) return undefined;
  const num = Number(text.replace(NON_NUMERIC_RE, ""));
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const isFeet = FEET_UNIT_RE.test(text);
  const meters = isFeet ? num / 3.28084 : num;
  const feet = isFeet ? num : num * 3.28084;
  const roundedM = Math.round(meters);
  const roundedFt = Math.round(feet);
  return {
    meters: roundedM,
    feet: roundedFt,
    formatted: `${INT_FORMAT.format(roundedFt)} ft · ${INT_FORMAT.format(roundedM)} m`,
  };
}

export function buildFeatureInspection(
  props: Record<string, unknown>,
  lngLat: LngLat,
  context: { kind?: FeatureKind; entry?: LibraryEntry } = {},
): FeatureInspection {
  if (context.kind === "waypoint") {
    const name = pickSingleTrimmed(props, "name") ?? "Saved waypoint";
    const notes = pickSingleTrimmed(props, "notes") ?? "Saved rig waypoint";
    return {
      kind: "waypoint",
      title: name,
      subtitle: "Rig waypoint",
      lngLat,
      rows: [["Notes", notes]],
    };
  }

  const role = context.entry?.role;
  let elev: { meters: number; feet: number; formatted: string } | undefined;
  let kind: FeatureKind;
  if (context.kind) {
    kind = context.kind;
    if (kind === "contour" || kind === "poi") elev = parseContourElevation(props);
  } else if (role === "mvum" || pickTrimmed(props, MVUM_DETECT_KEYS)) {
    kind = "mvum";
  } else {
    elev = parseContourElevation(props);
    if (role === "contours" || (elev && !pickTrimmed(props, NON_CONTOUR_KEYS))) {
      kind = "contour";
    } else if (role === "land-management" || pickTrimmed(props, LAND_DETECT_KEYS)) {
      kind = "land";
    } else {
      kind = "poi";
    }
  }

  if (kind === "contour") {
    const isIndex = props.index === 1 || props.index === true || props.INDEX === 1 || (elev !== undefined && elev.meters % 100 === 0);
    const rows: [string, string][] = [];
    if (elev) rows.push(["Elevation", elev.formatted]);
    if (context.entry?.vintage) rows.push(["Source", context.entry.vintage]);
    return {
      kind: "contour",
      title: elev ? elev.formatted : (pickTrimmed(props, CONTOUR_LABEL_KEYS) ?? "Contour line"),
      subtitle: isIndex ? "USGS 3DEP Index Contour" : "USGS 3DEP Intermediate Contour",
      lngLat,
      elevation: elev,
      rows,
    };
  }

  if (kind === "mvum") {
    const routeNum = pickTrimmed(props, MVUM_ROUTE_NUM_KEYS);
    const routeName = pickTrimmed(props, MVUM_ROUTE_NAME_KEYS);
    const vehicleClass = pickTrimmed(props, MVUM_VEHICLE_CLASS_KEYS) ?? "Motorized trail / forest road";
    const seasonRaw = pickTrimmed(props, MVUM_SEASON_KEYS);
    const seasonalSignal = `${vehicleClass} ${seasonRaw ?? ""}`.toLowerCase();
    const isSeasonal = seasonalSignal.includes("seasonal") || Boolean(seasonRaw && !YEAR_ROUND_RE.test(seasonRaw));
    const district = pickTrimmed(props, MVUM_DISTRICT_KEYS);
    const maint = pickSingleTrimmed(props, "operationalmaintlevel");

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
      agency: USFS_MVUM_BADGE,
      seasonBadge: { label: isSeasonal ? "Seasonal" : "Year-round", seasonal: isSeasonal },
      rows,
      accessNote: context.entry?.accessNote || DEFAULT_MVUM_NOTE,
    };
  }

  if (kind === "land") {
    const unitName = pickTrimmed(props, LAND_UNIT_KEYS);
    let firstManager: string | undefined;
    let agency: AgencyBadge | undefined;
    for (let i = 0; i < LAND_MANAGER_KEYS.length; i++) {
      const value = pickSingleTrimmed(props, LAND_MANAGER_KEYS[i]!);
      if (value === undefined) continue;
      if (firstManager === undefined) firstManager = value;
      if (!agency) agency = detectAgency(value);
    }
    if (firstManager === undefined) {
      firstManager = context.entry?.attribution ?? "BLM";
      agency = detectAgency(firstManager);
    }
    // Field by field, manager first: a unit's name can mention another agency.
    // A manager nobody recognizes stays unbadged rather than passing for BLM.
    if (!agency && unitName) agency = detectAgency(unitName);
    const managerLabel = agency?.label ?? firstManager;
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
  const poiName = pickTrimmed(props, POI_NAME_KEYS) ?? "Map feature";
  const category = pickTrimmed(props, POI_CATEGORY_KEYS);
  const formattedCategory = category ? category.replaceAll("_", " ") : undefined;
  const rows: [string, string][] = [];
  if (formattedCategory) rows.push(["Category", formattedCategory]);
  if (elev) rows.push(["Elevation", elev.formatted]);
  return {
    kind: "poi",
    title: poiName,
    subtitle: formattedCategory ?? "Map feature",
    lngLat,
    elevation: elev,
    rows,
  };
}
