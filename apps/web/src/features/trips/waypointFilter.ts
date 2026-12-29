import type { Waypoint, WaypointCategory } from "@/lib/api";
import { categoryLabel, normalizeWaypointCategory, WAYPOINT_CATEGORIES } from "@/lib/waypointMeta";

export type WaypointCategoryFilter = "all" | "uncategorized" | WaypointCategory;

export const DEFAULT_WAYPOINT_FILTER: WaypointCategoryFilter = "all";

export type WaypointCategoryCounts = Record<WaypointCategoryFilter, number>;

function categoryOf(waypoint: Waypoint): WaypointCategoryFilter {
  return normalizeWaypointCategory(waypoint.category) || "uncategorized";
}

export function waypointFilterActive(query: string, category: WaypointCategoryFilter): boolean {
  return query.trim().length > 0 || category !== DEFAULT_WAYPOINT_FILTER;
}

export function waypointCategoryCounts(waypoints: readonly Waypoint[]): WaypointCategoryCounts {
  const counts: WaypointCategoryCounts = {
    all: waypoints.length,
    uncategorized: 0,
    camp: 0,
    trailhead: 0,
    water: 0,
    hazard: 0,
    fuel: 0,
    pass: 0,
  };
  for (const waypoint of waypoints) counts[categoryOf(waypoint)] += 1;
  return counts;
}

function matchesQuery(waypoint: Waypoint, normalized: string): boolean {
  if (!normalized) return true;
  return [
    waypoint.name,
    normalizeWaypointCategory(waypoint.category),
    categoryLabel(waypoint.category),
    waypoint.notes ?? "",
    waypoint.lat.toFixed(4),
    waypoint.lon.toFixed(4),
  ].join(" ").toLowerCase().includes(normalized);
}

/**
 * Keeps the waypoint list and the map marker source in step: a pin is visible
 * only when both its category chip and the text query accept it.
 */
export function filterWaypoints(
  waypoints: readonly Waypoint[],
  query: string,
  category: WaypointCategoryFilter,
): Waypoint[] {
  const normalized = query.trim().toLowerCase();
  return waypoints.filter(waypoint =>
    (category === DEFAULT_WAYPOINT_FILTER || categoryOf(waypoint) === category)
    && matchesQuery(waypoint, normalized),
  );
}

export function waypointCategoryFilterLabel(category: WaypointCategoryFilter): string {
  if (category === "all") return "All";
  if (category === "uncategorized") return "Pins";
  return WAYPOINT_CATEGORIES.find(item => item.id === category)?.label ?? category;
}

export function waypointFilterSummary(total: number, shown: number): string {
  const noun = total === 1 ? "pin" : "pins";
  return shown === total ? `${total} ${noun}` : `Showing ${shown} of ${total} ${noun}`;
}
