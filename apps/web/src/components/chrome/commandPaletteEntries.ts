import type { Advisory, CatalogRegion, Pack, Track, UserDocument, Waypoint } from "@/lib/api";
import type { Theme } from "@/lib/cartography";
import { formatBounds, formatBytes, type QuickRegion, type Units } from "@/lib/geo";
import { categoryLabel, normalizeWaypointCategory } from "@/lib/waypointMeta";
import type { View } from "./Rail";
import type { CommandCandidate } from "./commandPaletteRanking";

export type PaletteIcon =
  | "view-map"
  | "view-trips"
  | "view-library"
  | "view-rig"
  | "action-search"
  | "action-route"
  | "action-layers"
  | "action-measure"
  | "action-bbox"
  | "action-theme"
  | "action-units"
  | "action-terrain"
  | "waypoint"
  | "pack"
  | "track"
  | "region"
  | "advisory"
  | "manual";

export interface PaletteEntry extends CommandCandidate {
  icon: PaletteIcon;
  run(): void;
}

export interface PaletteSource {
  view: View;
  theme: Theme;
  units: Units;
  terrain3d: boolean;
  waypoints: Waypoint[] | null;
  packs: Pack[] | null;
  tracks: Track[] | null;
  catalog: CatalogRegion[] | null;
  quickRegions: QuickRegion[];
  advisories: Advisory[] | null;
  documents: UserDocument[] | null;
}

export interface PaletteHandlers {
  selectView(view: View): void;
  toggleTheme(): void;
  toggleUnits(): void;
  toggleTerrain3d(): void;
  openLayers(): void;
  toggleMeasure(): void;
  startBBoxDraw(): void;
  searchPlaces(): void;
  openDirections(): void;
  showWaypoint(waypoint: Waypoint): void;
  showPack(pack: Pack): void;
  showTrack(track: Track): void;
  showRegion(region: QuickRegion): void;
  openCatalogRegion(region: CatalogRegion): void;
  showAdvisory(advisory: Advisory): void;
  showDocument(document: UserDocument): void;
}

const VIEW_LABELS: Record<View, { title: string; subtitle: string; icon: PaletteIcon; shortcut: string; keywords: string }> = {
  map: {
    title: "Map",
    subtitle: "Interactive map, place search, and field tools",
    icon: "view-map",
    shortcut: "1",
    keywords: "explore terrain layers locate follow measure",
  },
  trips: {
    title: "Trips & packs",
    subtitle: "Waypoints, GPX tracks, and offline trip packs",
    icon: "view-trips",
    shortcut: "2",
    keywords: "waypoint track gpx slice pack trips saved",
  },
  library: {
    title: "Library & catalog",
    subtitle: "Installed archives and offline region catalog",
    icon: "view-library",
    shortcut: "3",
    keywords: "offline region archive download acquire storage tiles maps",
  },
  reference: {
    title: "Field & rig",
    subtitle: "Advisories, manuals, rig pairing, backup, and diagnostics",
    icon: "view-rig",
    shortcut: "4",
    keywords: "advisory manual document rig backup engine wifi qr diagnostics",
  },
};

export function buildPaletteEntries(source: PaletteSource, handlers: PaletteHandlers): PaletteEntry[] {
  const entries: PaletteEntry[] = [];

  for (const view of ["map", "trips", "library", "reference"] as const) {
    const meta = VIEW_LABELS[view];
    entries.push({
      id: `view:${view}`,
      group: "Views",
      kind: "view",
      title: meta.title,
      subtitle: source.view === view ? `Current view · ${meta.subtitle}` : meta.subtitle,
      keywords: meta.keywords,
      shortcut: meta.shortcut,
      icon: meta.icon,
      run: () => handlers.selectView(view),
    });
  }

  const actions: { key: string; title: string; subtitle: string; icon: PaletteIcon; shortcut?: string; keywords: string; run(): void }[] = [
    {
      key: "search",
      title: "Search places",
      subtitle: "Focus the map search box for offline places, trails, and peaks",
      icon: "action-search",
      shortcut: "/",
      keywords: "find lookup geocode places trail peak",
      run: handlers.searchPlaces,
    },
    {
      key: "directions",
      title: "Open directions",
      subtitle: "Plan a route with start, via, and destination stops",
      icon: "action-route",
      keywords: "route navigate travel costing gpx",
      run: handlers.openDirections,
    },
    {
      key: "layers",
      title: "Toggle map layers",
      subtitle: "Basemap, overlays, terrain, locate, measure, and regions",
      icon: "action-layers",
      shortcut: "L",
      keywords: "layer overlay basemap opacity legend",
      run: handlers.openLayers,
    },
    {
      key: "measure",
      title: "Measure distance",
      subtitle: "Tap points on the map to measure bearing, distance, and area",
      icon: "action-measure",
      keywords: "ruler bearing distance area points",
      run: handlers.toggleMeasure,
    },
    {
      key: "bbox",
      title: "Draw trip pack box",
      subtitle: "Drag a bounding box on the map to slice an offline pack",
      icon: "action-bbox",
      keywords: "bounding box slice pack region acquire select",
      run: handlers.startBBoxDraw,
    },
    {
      key: "theme",
      title: "Toggle appearance",
      subtitle: source.theme === "day" ? "Day mode · switch to night" : "Night mode · switch to day",
      icon: "action-theme",
      shortcut: "D",
      keywords: "theme dark light night day style color",
      run: handlers.toggleTheme,
    },
    {
      key: "units",
      title: "Switch units",
      subtitle: source.units === "imperial" ? "Imperial (mi, ft) · switch to metric" : "Metric (km, m) · switch to imperial",
      icon: "action-units",
      keywords: "metric imperial miles kilometers feet meters distance elevation",
      run: handlers.toggleUnits,
    },
    {
      key: "terrain",
      title: source.terrain3d ? "Turn off 3D terrain" : "Turn on 3D terrain",
      subtitle: "Toggle pitched relief shading with elevation exaggeration",
      icon: "action-terrain",
      keywords: "3d terrain hillshade dem elevation pitch relief",
      run: handlers.toggleTerrain3d,
    },
  ];

  for (const action of actions) {
    entries.push({
      id: `action:${action.key}`,
      group: "Actions",
      kind: "action",
      title: action.title,
      subtitle: action.subtitle,
      keywords: action.keywords,
      ...(action.shortcut ? { shortcut: action.shortcut } : {}),
      icon: action.icon,
      run: action.run,
    });
  }

  for (const waypoint of source.waypoints ?? []) {
    const category = normalizeWaypointCategory(waypoint.category);
    const label = categoryLabel(category);
    entries.push({
      id: `waypoint:${waypoint.id}`,
      group: "Waypoints",
      kind: "waypoint",
      title: waypoint.name || "Unnamed waypoint",
      subtitle: [label, waypoint.notes, `${waypoint.lat.toFixed(4)}, ${waypoint.lon.toFixed(4)}`].filter(Boolean).join(" · "),
      keywords: `${waypoint.notes} ${waypoint.category ?? ""} ${label}`,
      icon: "waypoint",
      run: () => handlers.showWaypoint(waypoint),
    });
  }

  for (const pack of source.packs ?? []) {
    entries.push({
      id: `pack:${pack.id}`,
      group: "Packs",
      kind: "pack",
      title: pack.name || pack.id,
      subtitle: `${formatBytes(pack.bytes)} · ${pack.placeCount.toLocaleString()} places · ${formatBounds(pack.bounds)}`,
      keywords: `${pack.id} offline trip pack ${pack.signed ? "verified signed" : ""}`,
      icon: "pack",
      run: () => handlers.showPack(pack),
    });
  }

  for (const track of source.tracks ?? []) {
    entries.push({
      id: `track:${track.id}`,
      group: "Tracks",
      kind: "track",
      title: track.name || "Saved GPX track",
      subtitle: `${track.points} pts · ${formatBounds(track.bounds)}`,
      keywords: `${track.name} gpx saved track`,
      icon: "track",
      run: () => handlers.showTrack(track),
    });
  }

  const quickById = new Map(source.quickRegions.map(region => [region.id, region]));
  const seenRegions = new Set<string>();
  for (const region of source.catalog ?? []) {
    seenRegions.add(region.id);
    const quick = quickById.get(region.id);
    const datasetText = (region.datasets ?? []).map(dataset => `${dataset.role} ${dataset.title}`).join(" ");
    entries.push({
      id: `region:${region.id}`,
      group: "Regions",
      kind: "region",
      title: region.name,
      subtitle: `${region.installed ? "Installed" : "Available"}${region.subtitle ? ` · ${region.subtitle}` : ` · ${formatBounds(region.bounds)}`}`,
      keywords: `${region.id} ${region.subtitle} offline region ${datasetText}`,
      icon: "region",
      run: () => (quick ? handlers.showRegion(quick) : handlers.openCatalogRegion(region)),
    });
  }
  for (const region of source.quickRegions) {
    if (seenRegions.has(region.id)) continue;
    entries.push({
      id: `region:${region.id}`,
      group: "Regions",
      kind: "region",
      title: region.label,
      subtitle: `Installed basemap · ${formatBounds(region.bounds)}`,
      keywords: `${region.id} offline map region basemap`,
      icon: "region",
      run: () => handlers.showRegion(region),
    });
  }

  for (const advisory of source.advisories ?? []) {
    entries.push({
      id: `advisory:${advisory.id}`,
      group: "Advisories",
      kind: "advisory",
      title: advisory.title,
      subtitle: `${advisory.expired ? "Expired" : "Active"} · ${advisory.source}`,
      keywords: `${advisory.body} ${advisory.source} field advisory closure snow`,
      icon: "advisory",
      run: () => handlers.showAdvisory(advisory),
    });
  }

  for (const document of source.documents ?? []) {
    entries.push({
      id: `manual:${document.id}`,
      group: "Manuals",
      kind: "manual",
      title: document.title || document.filename,
      subtitle: `${document.filename} · ${formatBytes(document.bytes)}`,
      keywords: `${document.filename} offline manual pdf reference document`,
      icon: "manual",
      run: () => handlers.showDocument(document),
    });
  }

  return entries;
}
