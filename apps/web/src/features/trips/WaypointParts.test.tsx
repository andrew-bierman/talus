import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Waypoint } from "@/lib/api";
import { WaypointListBody } from "./WaypointParts";
import { MapStatusBanners } from "@/features/map/MapFloatingChrome";
import type { WaypointCategoryFilter } from "./waypointFilter";

const waypoints: Waypoint[] = [
  { id: "a", name: "Turquoise Lake Camp", lat: 39.25, lon: -106.35, notes: "Water pump", category: "camp", createdAt: "2026-01-01T00:00:00Z" },
  { id: "b", name: "Halfmoon Trailhead", lat: 39.19, lon: -106.38, notes: "", category: "trailhead", createdAt: "2026-01-01T00:00:00Z" },
  { id: "c", name: "Mosquito Pass Saddle", lat: 39.28, lon: -106.18, notes: "Snow", category: "pass", createdAt: "2026-01-01T00:00:00Z" },
  { id: "d", name: "Creek Crossing", lat: 39.21, lon: -106.31, notes: "", category: "", createdAt: "2026-01-01T00:00:00Z" },
];

function renderList({
  query = "",
  category = "all" as WaypointCategoryFilter,
  list = waypoints,
}: {
  query?: string;
  category?: WaypointCategoryFilter;
  list?: Waypoint[];
} = {}): string {
  return renderToStaticMarkup(
    <WaypointListBody
      waypoints={list}
      filterQuery={query}
      filterCategory={category}
      onFilterQuery={() => {}}
      onFilterCategory={() => {}}
      onClearFilter={() => {}}
      onFly={() => {}}
      onRouteTo={() => {}}
      onDelete={async () => "deleted"}
    />,
  );
}

describe("waypoint list filters", () => {
  test("renders category chips with counts and a synced map summary", () => {
    const html = renderList();
    expect(html).toContain('id="waypoint-category-filter"');
    expect(html).toContain('id="waypoint-filter-all"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-waypoint-filter-category="camp"');
    expect(html).toContain('data-waypoint-filter-category="uncategorized"');
    expect(html).toContain("4 pins · map synced");
    expect(html).toContain("Turquoise Lake Camp");
    expect(html).toContain("Halfmoon Trailhead");
    expect(html).not.toContain("waypoint-clear-filter");
  });

  test("filters list rows and labels the map as filtered", () => {
    const html = renderList({ category: "camp" });
    expect(html).toContain("Showing 1 of 4 pins · map filtered");
    expect(html).toContain("Turquoise Lake Camp");
    expect(html).not.toContain("Halfmoon Trailhead");
    expect(html).toContain('data-waypoint-filter-category="camp"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('id="waypoint-clear-filter"');
  });

  test("shows a clearable empty state when the query hides every pin", () => {
    const html = renderList({ query: "nonexistent" });
    expect(html).toContain("Showing 0 of 4 pins · map filtered");
    expect(html).toContain("No waypoints match the current filter.");
    expect(html).not.toContain('id="waypoint-list"');
  });

  test("keeps the compact list without filters for a single pin", () => {
    const html = renderList({ list: [waypoints[0]!] });
    expect(html).toContain("Turquoise Lake Camp");
    expect(html).not.toContain('id="waypoint-category-filter"');
  });

  test("shows a clearable map banner while a waypoint filter is active", () => {
    const html = renderToStaticMarkup(
      <MapStatusBanners
        mapChrome
        shiftedForTrips={false}
        bannerMessage=""
        measurePoints={[]}
        onClearMeasure={() => {}}
        activeDraw={false}
        drawnBounds={null}
        drawnArea={null}
        units="metric"
        onFinishDraw={() => {}}
        onStartRedraw={() => {}}
        onClearDraw={() => {}}
        preview={null}
        onDismissPreview={() => {}}
        waypointFilterNote="Showing 1 of 4 pins · map filtered"
        onClearWaypointFilter={() => {}}
        outsideCoverage={false}
        credit={null}
      />,
    );
    expect(html).toContain('id="waypoint-filter-banner"');
    expect(html).toContain("Showing 1 of 4 pins · map filtered");
    expect(html).toContain('id="waypoint-filter-banner-clear"');
  });
});
