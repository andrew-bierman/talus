import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CommandPaletteResults } from "@/components/chrome/CommandPalette";
import { groupCommandEntries, rankCommandEntries, type CommandCandidate } from "@/components/chrome/commandPaletteRanking";
import { buildPaletteEntries, type PaletteHandlers, type PaletteSource } from "@/components/chrome/commandPaletteEntries";
import { Rail } from "@/components/chrome/Rail";
import type { Advisory, CatalogRegion, Pack, Track, UserDocument, Waypoint } from "@/lib/api";

function candidate(overrides: Partial<CommandCandidate> & Pick<CommandCandidate, "id" | "group" | "kind" | "title">): CommandCandidate {
  return overrides;
}

function entry(overrides: Partial<CommandCandidate> & Pick<CommandCandidate, "id" | "group" | "kind" | "title">) {
  return { ...candidate(overrides), icon: "waypoint" as const, run() {} };
}

const waypoints: Waypoint[] = Array.from({ length: 5 }, (_, index) => ({
  id: `wp-${index + 1}`,
  name: index === 0 ? "Turquoise Lake Camp" : `Campsite ${index + 1}`,
  lat: 39.25 + index * 0.01,
  lon: -106.29 - index * 0.01,
  notes: index === 0 ? "Snow melt water near the pass" : "",
  category: index === 0 ? "camp" : "water",
  createdAt: "2026-01-01T00:00:00Z",
}));

const pack: Pack = {
  id: "pack-halfmoon",
  name: "Halfmoon Basin",
  bounds: [-106.4, 39.2, -106.2, 39.3],
  bytes: 2_400_000,
  placeCount: 128,
  manifestUrl: "/api/packs/pack-halfmoon/manifest",
  createdAt: "2026-01-01T00:00:00Z",
  signed: true,
};

const track: Track = {
  id: "track-1",
  name: "Halfmoon Basin Trail",
  gpx: "<gpx/>",
  bounds: [-106.4, 39.2, -106.2, 39.3],
  points: 42,
  createdAt: "2026-01-01T00:00:00Z",
};

const catalogRegion: CatalogRegion = {
  id: "colorado",
  name: "Colorado Rockies",
  subtitle: "Includes 14ers and trailheads",
  bounds: [-106.6, 39.0, -105.8, 39.6],
  estimatedBytes: 1_000_000_000,
  installed: false,
  installedLayers: null,
  datasets: [{ role: "tiles", title: "Topo tiles", estimatedBytes: 900_000_000, source: "local", license: "ODbL", installed: false }],
  recipeCommand: "talus region acquire colorado",
};

const installedCatalogRegion: CatalogRegion = {
  ...catalogRegion,
  id: "front-range",
  name: "Front Range",
  installed: true,
  installedLayers: ["tiles"],
};

const advisory: Advisory = {
  id: "adv-1",
  title: "Trail Ridge Road closure",
  source: "NPS",
  body: "Closed for snow and ice",
  issuedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2026-02-01T00:00:00Z",
  expired: false,
};

const document: UserDocument = {
  id: "doc-1",
  title: "Rig Field Manual",
  filename: "rig-manual.pdf",
  contentType: "application/pdf",
  bytes: 512_000,
  createdAt: "2026-01-01T00:00:00Z",
};

function source(overrides: Partial<PaletteSource> = {}): PaletteSource {
  return {
    view: "map",
    theme: "day",
    units: "imperial",
    terrain3d: false,
    waypoints: [waypoints[0]!],
    packs: [pack],
    tracks: [track],
    catalog: [installedCatalogRegion, catalogRegion],
    quickRegions: [{ id: "front-range", label: "Front Range", bounds: [-106.4, 39.2, -106.2, 39.3], packId: "pack-front", basemap: { id: "front-range" } as never }],
    advisories: [advisory],
    documents: [document],
    ...overrides,
  };
}

function handlers(): PaletteHandlers {
  return {
    selectView() {},
    toggleTheme() {},
    toggleUnits() {},
    toggleTerrain3d() {},
    openLayers() {},
    toggleMeasure() {},
    startBBoxDraw() {},
    searchPlaces() {},
    openDirections() {},
    showWaypoint() {},
    showPack() {},
    showTrack() {},
    showRegion() {},
    openCatalogRegion() {},
    showAdvisory() {},
    showDocument() {},
  };
}

describe("command palette ranking", () => {
  const entries = [
    candidate({ id: "view:map", group: "Views", kind: "view", title: "Map", subtitle: "Interactive map" }),
    candidate({ id: "action:layers", group: "Actions", kind: "action", title: "Toggle map layers", keywords: "overlay basemap" }),
    candidate({ id: "waypoint:1", group: "Waypoints", kind: "waypoint", title: "Turquoise Lake Camp", subtitle: "Camp · Snow melt water near the pass" }),
    candidate({ id: "waypoint:2", group: "Waypoints", kind: "waypoint", title: "Campsite 1", subtitle: "Water" }),
    candidate({ id: "pack:1", group: "Packs", kind: "pack", title: "Halfmoon Basin", subtitle: "2.4 MB · 128 places" }),
    candidate({ id: "region:1", group: "Regions", kind: "region", title: "Colorado Rockies", subtitle: "Available · Includes 14ers" }),
  ];

  test("empty query keeps views and actions and samples saved groups", () => {
    const manyWaypoints = Array.from({ length: 5 }, (_, index) =>
      candidate({ id: `waypoint:${index}`, group: "Waypoints", kind: "waypoint", title: `Camp ${index}` }));
    const ranked = rankCommandEntries([...entries.filter(item => item.group !== "Waypoints"), ...manyWaypoints], "");
    expect(ranked.filter(item => item.group === "Views")).toHaveLength(1);
    expect(ranked.filter(item => item.group === "Actions")).toHaveLength(1);
    expect(ranked.filter(item => item.group === "Waypoints")).toHaveLength(3);
    expect(ranked.map(item => item.id)).toEqual(["view:map", "action:layers", "waypoint:0", "waypoint:1", "waypoint:2", "pack:1", "region:1"]);
  });

  test("ranks exact and prefix title matches first and requires every token", () => {
    expect(rankCommandEntries(entries, "Halfmoon")[0]?.id).toBe("pack:1");
    expect(rankCommandEntries(entries, "turquoise camp")[0]?.id).toBe("waypoint:1");
    expect(rankCommandEntries(entries, "snow pass")[0]?.id).toBe("waypoint:1");
    expect(rankCommandEntries(entries, "overlay")[0]?.id).toBe("action:layers");
    expect(rankCommandEntries(entries, "halfmoon turquoise")).toEqual([]);
  });

  test("normalizes accents and caps noisy groups", () => {
    const accented = [candidate({ id: "wp:a", group: "Waypoints", kind: "waypoint", title: "Cañon Camp" })];
    expect(rankCommandEntries(accented, "canon camp")).toHaveLength(1);

    const many = Array.from({ length: 10 }, (_, index) =>
      candidate({ id: `weird-${index}`, group: "Waypoints", kind: "waypoint", title: `Trail camp ${index}` }));
    expect(rankCommandEntries(many, "trail", { perGroup: 2, limit: 10 })).toHaveLength(2);
  });

  test("groups consecutive ranked entries by category", () => {
    const grouped = groupCommandEntries(rankCommandEntries(entries, "map"));
    expect(grouped.map(group => group.group)).toEqual(["Views", "Actions"]);
    expect(grouped[0]?.items[0]?.id).toBe("view:map");
    const camps = groupCommandEntries(rankCommandEntries(entries, "camp"));
    expect(camps.map(group => group.group)).toEqual(["Waypoints"]);
  });
});

describe("command palette source entries", () => {
  test("indexes saved rig data and invokes the matching action", () => {
    const calls: string[] = [];
    const wired: PaletteHandlers = {
      ...handlers(),
      selectView: view => calls.push(`view:${view}`),
      toggleTheme: () => calls.push("theme"),
      showWaypoint: wp => calls.push(`waypoint:${wp.id}`),
      showPack: value => calls.push(`pack:${value.id}`),
      showTrack: value => calls.push(`track:${value.id}`),
      showRegion: region => calls.push(`region:${region.id}`),
      openCatalogRegion: region => calls.push(`catalog:${region.id}`),
      showAdvisory: value => calls.push(`advisory:${value.id}`),
      showDocument: value => calls.push(`document:${value.id}`),
    };
    const entries = buildPaletteEntries(source(), wired);
    const byId = new Map(entries.map(item => [item.id, item]));

    expect(byId.get("view:map")?.subtitle).toContain("Current view");
    expect(byId.get("action:theme")?.subtitle).toContain("Day mode");
    expect(byId.get("action:units")?.subtitle).toContain("Imperial");
    expect(byId.get("waypoint:wp-1")?.subtitle).toContain("Camp");
    expect(byId.get("waypoint:wp-1")?.keywords).toContain("Snow melt water");
    expect(byId.get("pack:pack-halfmoon")?.subtitle).toContain("128 places");
    expect(byId.get("track:track-1")?.subtitle).toContain("42 pts");
    expect(byId.get("region:front-range")?.subtitle).toContain("Installed");
    expect(byId.get("region:colorado")?.subtitle).toContain("Available");
    expect(byId.get("advisory:adv-1")?.subtitle).toContain("Active");
    expect(byId.get("manual:doc-1")?.subtitle).toContain("rig-manual.pdf");

    for (const id of [
      "action:theme", "waypoint:wp-1", "pack:pack-halfmoon", "track:track-1",
      "region:front-range", "region:colorado", "advisory:adv-1", "manual:doc-1", "view:library",
    ]) byId.get(id)?.run();
    expect(calls).toEqual([
      "theme", "waypoint:wp-1", "pack:pack-halfmoon", "track:track-1",
      "region:front-range", "catalog:colorado", "advisory:adv-1", "document:doc-1", "view:library",
    ]);
  });

  test("uses quick regions when the catalog has not loaded", () => {
    const entries = buildPaletteEntries(source({ catalog: null }), handlers());
    expect(entries.some(item => item.id === "region:front-range" && item.subtitle?.includes("Installed basemap"))).toBe(true);
  });
});

describe("command palette accessibility and rail entry point", () => {
  test("renders options with selection state and an empty state", () => {
    const groups = groupCommandEntries([
      entry({ id: "action:layers", group: "Actions", kind: "action", title: "Toggle map layers", subtitle: "Basemap", shortcut: "L" }),
      entry({ id: "waypoint:wp-1", group: "Waypoints", kind: "waypoint", title: "Turquoise Lake Camp", subtitle: "Camp" }),
    ]);
    const html = renderToStaticMarkup(
      <CommandPaletteResults groups={groups} activeIndex={1} query="camp" onHover={() => {}} onSelect={() => {}} />,
    );
    expect(html).toContain('id="command-palette-list"');
    expect(html).toContain('role="listbox"');
    expect(html.match(/role="option"/g)).toHaveLength(2);
    expect(html).toContain('data-command-id="waypoint:wp-1"');
    expect(html).toMatch(/data-command-id="waypoint:wp-1"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-command-id="waypoint:wp-1"/);
    expect(html).toContain("<kbd");
    expect(html).toContain(">L</kbd>");

    const empty = renderToStaticMarkup(
      <CommandPaletteResults groups={[]} activeIndex={-1} query="nowhere" onHover={() => {}} onSelect={() => {}} />,
    );
    expect(empty).toContain('id="command-palette-empty"');
    expect(empty).toContain("nowhere");
  });

  test("rail advertises the command shortcut and keeps its shortcut popover trigger", () => {
    const html = renderToStaticMarkup(
      <Rail view="map" onView={() => {}} health="ok" expiredAdvisories={0} onOpenPalette={() => {}} />,
    );
    expect(html).toContain('id="rail-palette-btn"');
    expect(html).toContain('aria-label="Open quick jump"');
    expect(html).toContain('id="rail-shortcuts-btn"');
    expect(html).toContain("⌘K");
  });
});
