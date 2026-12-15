import type { Waypoint, WaypointCategory } from "./api";

export const WAYPOINT_CATEGORIES: readonly { id: WaypointCategory; label: string; color: string }[] = [
  { id: "camp", label: "Camp", color: "#34c759" },
  { id: "trailhead", label: "Trailhead", color: "#007aff" },
  { id: "water", label: "Water", color: "#32ade6" },
  { id: "hazard", label: "Hazard", color: "#ff3b30" },
  { id: "fuel", label: "Fuel", color: "#ff9500" },
  { id: "pass", label: "Pass", color: "#af52de" },
] as const;

export const DEFAULT_WAYPOINT_COLOR = "#ff9500";

const VALID_IDS = new Set<string>(WAYPOINT_CATEGORIES.map(item => item.id));

export function normalizeWaypointCategory(raw: string | undefined | null): WaypointCategory | "" {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return VALID_IDS.has(cleaned) ? (cleaned as WaypointCategory) : "";
}

export function categoryColor(category: string | undefined | null): string {
  const normalized = normalizeWaypointCategory(category);
  return WAYPOINT_CATEGORIES.find(item => item.id === normalized)?.color ?? DEFAULT_WAYPOINT_COLOR;
}

export function categoryLabel(category: string | undefined | null): string {
  const normalized = normalizeWaypointCategory(category);
  return WAYPOINT_CATEGORIES.find(item => item.id === normalized)?.label ?? "";
}

export function waypointCategory(waypoint: Pick<Waypoint, "category">): WaypointCategory | "" {
  return normalizeWaypointCategory(waypoint.category);
}
