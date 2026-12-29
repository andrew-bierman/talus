import type { Costing, RouteResponse } from "@/lib/api";
import { elevationClimb, formatDistance, type Units } from "@/lib/geo";

export interface RouteCostingOption {
  value: Costing;
  label: string;
}

export const ROUTE_COSTING_OPTIONS: RouteCostingOption[] = [
  { value: "auto", label: "Road" },
  { value: "overland_4x4", label: "4×4" },
  { value: "truck", label: "Rig" },
  { value: "bicycle", label: "Bike" },
  { value: "pedestrian", label: "Hike" },
];

export function routeCostingLabel(costing: Costing): string {
  return ROUTE_COSTING_OPTIONS.find(option => option.value === costing)?.label ?? costing;
}

export interface RouteStats {
  distanceKm: number;
  durationSeconds: number;
  ascentM: number;
  descentM: number;
  climbVisible: boolean;
}

export function routeClimb(route: RouteResponse): { ascentM: number; descentM: number; visible: boolean } {
  const derived = elevationClimb(route.elevationProfile);
  const ascentM = typeof route.ascentMeters === "number" ? route.ascentMeters : derived.ascentM;
  const descentM = typeof route.descentMeters === "number" ? route.descentMeters : derived.descentM;
  const hasProfile = Boolean(route.elevationProfile && route.elevationProfile.length >= 2);
  return { ascentM, descentM, visible: ascentM > 0 || descentM > 0 || hasProfile };
}

export function routeStats(route: RouteResponse): RouteStats {
  const climb = routeClimb(route);
  return {
    distanceKm: route.distanceKm,
    durationSeconds: route.durationSeconds,
    ascentM: climb.ascentM,
    descentM: climb.descentM,
    climbVisible: climb.visible,
  };
}

export type RouteBadge = "fastest" | "shortest" | "least-climb";

export const ROUTE_BADGE_LABELS: Record<RouteBadge, string> = {
  fastest: "Fastest",
  shortest: "Shortest",
  "least-climb": "Least climb",
};

export interface RouteComparisonEntry {
  costing: Costing;
  label: string;
  route: RouteResponse;
  stats: RouteStats;
  badges: RouteBadge[];
  active: boolean;
  deltas: {
    durationSeconds: number;
    distanceKm: number;
    ascentM: number;
    descentM: number;
  };
}

function uniqueRoutesByCosting(routes: RouteResponse[]): RouteResponse[] {
  const seen = new Set<Costing>();
  const out: RouteResponse[] = [];
  for (const route of routes) {
    if (seen.has(route.costing)) continue;
    seen.add(route.costing);
    out.push(route);
  }
  return out;
}

/**
 * Ranks already-computed routes side by side. Deltas are relative to the
 * active profile on the map, falling back to the fastest route when the
 * active profile is unavailable or failed to compute.
 */
export function compareRouteEntries(routes: RouteResponse[], activeCosting: Costing): RouteComparisonEntry[] {
  const unique = uniqueRoutesByCosting(routes);
  if (unique.length === 0) return [];

  const statsByCosting = new Map<Costing, RouteStats>();
  for (const route of unique) statsByCosting.set(route.costing, routeStats(route));

  const allStats = [...statsByCosting.values()];
  const fastest = Math.min(...allStats.map(stats => stats.durationSeconds));
  const shortest = Math.min(...allStats.map(stats => stats.distanceKm));
  const hasClimb = allStats.some(stats => stats.ascentM > 0);
  const leastClimb = Math.min(...allStats.map(stats => stats.ascentM));

  const baseline =
    unique.find(route => route.costing === activeCosting) ??
    unique.reduce((best, route) =>
      statsByCosting.get(route.costing)!.durationSeconds < statsByCosting.get(best.costing)!.durationSeconds ? route : best,
    );
  const baselineStats = statsByCosting.get(baseline.costing)!;

  const order = new Map(ROUTE_COSTING_OPTIONS.map((option, index) => [option.value, index]));
  return unique
    .map((route): RouteComparisonEntry => {
      const stats = statsByCosting.get(route.costing)!;
      const badges: RouteBadge[] = [];
      if (stats.durationSeconds === fastest) badges.push("fastest");
      if (stats.distanceKm === shortest) badges.push("shortest");
      if (hasClimb && stats.ascentM === leastClimb) badges.push("least-climb");
      return {
        costing: route.costing,
        label: routeCostingLabel(route.costing),
        route,
        stats,
        badges,
        active: route.costing === activeCosting,
        deltas: {
          durationSeconds: stats.durationSeconds - baselineStats.durationSeconds,
          distanceKm: stats.distanceKm - baselineStats.distanceKm,
          ascentM: stats.ascentM - baselineStats.ascentM,
          descentM: stats.descentM - baselineStats.descentM,
        },
      };
    })
    .sort((a, b) => a.stats.durationSeconds - b.stats.durationSeconds || (order.get(a.costing) ?? 0) - (order.get(b.costing) ?? 0));
}

export type RouteRequest = (body: {
  costing: Costing;
  waypoints: { longitude: number; latitude: number; name: string }[];
}) => Promise<RouteResponse>;

export interface RouteComparisonFailure {
  costing: Costing;
  label: string;
  message: string;
}

export interface RouteComparisonOutcome {
  routes: RouteResponse[];
  failures: RouteComparisonFailure[];
}

/**
 * Fetches every routing profile for the same stops while keeping the active
 * profile's response in place. Individual failures are reported per profile so
 * a missing costing does not discard the rest of the comparison.
 */
export async function requestRouteComparison({
  activeRoute,
  waypoints,
  request,
}: {
  activeRoute: RouteResponse | null;
  waypoints: { longitude: number; latitude: number; name: string }[];
  request: RouteRequest;
}): Promise<RouteComparisonOutcome> {
  const settled = await Promise.all(
    ROUTE_COSTING_OPTIONS.map(async (option): Promise<{ option: RouteCostingOption; route?: RouteResponse; error?: string }> => {
      if (activeRoute && activeRoute.costing === option.value) return { option, route: activeRoute };
      try {
        return { option, route: await request({ costing: option.value, waypoints }) };
      } catch (error) {
        return { option, error: error instanceof Error && error.message ? error.message : "Profile unavailable." };
      }
    }),
  );

  const routes: RouteResponse[] = [];
  const failures: RouteComparisonFailure[] = [];
  for (const item of settled) {
    if (item.route) routes.push(item.route);
    else failures.push({ costing: item.option.value, label: item.option.label, message: item.error ?? "Profile unavailable." });
  }
  return { routes, failures };
}

export function formatDurationDelta(seconds: number): string {
  if (Math.abs(seconds) < 30) return "same time";
  const minutes = Math.max(1, Math.round(Math.abs(seconds) / 60));
  const sign = seconds > 0 ? "+" : "−";
  if (minutes < 60) return `${sign}${minutes} min`;
  return `${sign}${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export function formatDistanceDelta(km: number, units: Units): string {
  if (Math.abs(km) < 0.05) return "same distance";
  const sign = km > 0 ? "+" : "−";
  return `${sign}${formatDistance(Math.abs(km), units)}`;
}

export function formatClimbDelta(meters: number, units: Units): string {
  if (Math.abs(meters) < 5) return "same climb";
  const sign = meters > 0 ? "+" : "−";
  const value = units === "imperial"
    ? `${Math.round(Math.abs(meters) * 3.28084).toLocaleString()} ft`
    : `${Math.round(Math.abs(meters)).toLocaleString()} m`;
  return `${sign}${value}`;
}
