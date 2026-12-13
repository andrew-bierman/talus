import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGeolocation } from "@/features/map/useGeolocation";
import { FeatureInspector } from "@/features/map/FeatureInspector";
import { FieldHud } from "@/features/map/FieldHud";
import { RoutePanel, SearchOmnibox, type PickMode } from "@/features/map/Cockpit";
import { LayersPopover } from "@/features/map/LayersPopover";
import { LiquidGlassDefs } from "@/components/liquid";
import { QrModal } from "@/features/rig/QrModal";
import { Rail, type Health, type View } from "@/components/chrome/Rail";
import { TripsPanel, type SliceMode } from "@/features/trips/TripsPanel";

const loadLibraryView = () => import("./features/library/LibraryView");
const loadReferenceView = () => import("./features/rig/ReferenceView");
const LibraryView = lazy(() => loadLibraryView().then(mod => ({ default: mod.LibraryView })));
const ReferenceView = lazy(() => loadReferenceView().then(mod => ({ default: mod.ReferenceView })));
import { cx } from "@/components/ui/primitives";
import { api, isAdvisoryExpired, type Bounds, type Capabilities, type Costing, type LibraryEntry, type LngLat, type RouteResponse, type SearchMatch, type Track, type Waypoint } from "./lib/api";
import {
  activeViewAtom,
  layersOpenAtom,
  legendOpenAtom,
  qrTargetAtom,
  searchPackIdAtom,
  terrain3dAtom,
  themeAtom,
  unitsAtom,
} from "./lib/atoms";
import type { Glyphs } from "./lib/cartography";
import {
  bboxPolygon, boundsMetrics, bufferBounds, contains, deriveQuickRegions, feature, featureCollection,
  formatBoxSummary, formatDistance, parseLngLat, pathKm, type QuickRegion,
} from "./lib/geo";
import { buildGPX, buildRouteGPX, parseGPX, type ParsedGPX } from "./lib/gpx";
import type { FeatureInspection } from "./lib/inspector";
import {
  invalidateApplianceQueries,
  probeGlyphs,
  queryKeys,
  useAdvisoriesQuery,
  useCapabilitiesQuery,
  useCatalogQuery,
  useCollectionsQuery,
  useCreateTrackMutation,
  useCreateWaypointMutation,
  useDeletePackMutation,
  useDeleteTrackMutation,
  useDeleteWaypointMutation,
  useDiscoveryQuery,
  useDocumentsQuery,
  useLibraryQuery,
  usePacksQuery,
  useSlicePackMutation,
  useTracksQuery,
  useWaypointsQuery,
} from "./lib/queries";
import { MapEngine, type EngineEvents, type LayerControl, type ViewState } from "@/features/map/engine";

const OVERLAY_ROLES = new Set(["land-management", "mvum", "contours"]);
const EMPTY_ENTRIES: LibraryEntry[] = [];
const NO_STATUS = { text: "", error: false };
const DEFAULT_DISCLAIMER = "OpenStreetMap routing does not enforce USFS MVUM designations, seasonal open dates, vehicle width or clearance classes, or emergency closures.";

function defaultControl(entry: LibraryEntry, overlay: boolean): LayerControl {
  if (overlay) return { visible: true, opacity: 1 };
  if (entry.role === "terrain") return { visible: true, opacity: 0.42 };
  if (entry.role === "imagery") return { visible: false, opacity: 0.88 };
  return { visible: true, opacity: 1 };
}

function rigHealth(caps: Capabilities | null, libraryError: string): Health {
  if (libraryError || caps?.basemap.state === "unavailable") return "error";
  if (!caps) return "warn";
  return Object.values(caps).some(cap => cap.state === "unavailable" || cap.state === "degraded") ? "warn" : "ok";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

interface LoadedGPX extends ParsedGPX {
  xml: string;
  name: string;
}

type Status = { text: string; error: boolean };
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export function App() {
  const queryClient = useQueryClient();
  const libraryQuery = useLibraryQuery();
  const capabilitiesQuery = useCapabilitiesQuery();
  const discoveryQuery = useDiscoveryQuery();
  const collectionsQuery = useCollectionsQuery();
  const catalogQuery = useCatalogQuery();
  const packsQuery = usePacksQuery();
  const waypointsQuery = useWaypointsQuery();
  const tracksQuery = useTracksQuery();
  const documentsQuery = useDocumentsQuery();
  const advisoriesQuery = useAdvisoriesQuery();

  const slicePackMutation = useSlicePackMutation();
  const deletePackMutation = useDeletePackMutation();
  const createWaypointMutation = useCreateWaypointMutation();
  const deleteWaypointMutation = useDeleteWaypointMutation();
  const createTrackMutation = useCreateTrackMutation();
  const deleteTrackMutation = useDeleteTrackMutation();

  const data = useMemo(
    () => ({
      library: libraryQuery.data ?? null,
      libraryError:
        libraryQuery.error instanceof Error
          ? libraryQuery.error.message
          : libraryQuery.isError
            ? "Library unavailable"
            : "",
      capabilities: capabilitiesQuery.data ?? null,
      discovery: discoveryQuery.data ?? null,
      collections: collectionsQuery.data ?? null,
      catalog: catalogQuery.data ?? null,
      packs: packsQuery.data ?? null,
      documents: documentsQuery.data ?? null,
      advisories: advisoriesQuery.data ?? null,
      waypoints: waypointsQuery.data ?? null,
      tracks: tracksQuery.data ?? null,
    }),
    [
      libraryQuery.data,
      libraryQuery.error,
      libraryQuery.isError,
      capabilitiesQuery.data,
      discoveryQuery.data,
      collectionsQuery.data,
      catalogQuery.data,
      packsQuery.data,
      documentsQuery.data,
      advisoriesQuery.data,
      waypointsQuery.data,
      tracksQuery.data,
    ],
  );

  const [view, setView] = useAtom(activeViewAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const [units, setUnits] = useAtom(unitsAtom);
  const [terrain3d, setTerrain3d] = useAtom(terrain3dAtom);
  const [glyphs, setGlyphs] = useState<Glyphs | null | undefined>(undefined);
  const [qrTarget, setQRTarget] = useAtom(qrTargetAtom);
  const [layersOpen, setLayersOpen] = useAtom(layersOpenAtom);

  // Map
  const mapContainer = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const [basemapID, setBasemapID] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, LayerControl>>({});
  const [mapReady, setMapReady] = useState(false);
  const [mapMessage, setMapMessage] = useState("");
  const [viewState, setViewState] = useState<ViewState | null>(null);
  const [cursor, setCursor] = useState<LngLat | null>(null);
  const [inspection, setInspection] = useState<FeatureInspection | null>(null);
  const [pickMode, setPickMode] = useState<PickMode>("");
  const [preview, setPreview] = useState<{ bounds: Bounds; title: string } | null>(null);
  const [legendOpen, setLegendOpen] = useAtom(legendOpenAtom);

  // Search & Field data
  const [searchPackID, setSearchPackID] = useAtom(searchPackIdAtom);
  const [gpx, setGPX] = useState<LoadedGPX | null>(null);
  const [gpxStatus, setGPXStatus] = useState<Status>(NO_STATUS);
  const gpxVersion = useRef(0);
  const [trackSaveName, setTrackSaveName] = useState("");
  const [trackStatus, setTrackStatus] = useState<Status>(NO_STATUS);
  const [searchPin, setSearchPin] = useState<SearchMatch | null>(null);
  const [waypointStatus, setWaypointStatus] = useState<Status>(NO_STATUS);
  const [pickedWaypoint, setPickedWaypoint] = useState<LngLat | null>(null);

  // Routing
  const [routeOpen, setRouteOpen] = useState(false);
  const [costing, setCosting] = useState<Costing>("auto");
  const [routeStart, setRouteStart] = useState("");
  const [routeEnd, setRouteEnd] = useState("");
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const [routeStatus, setRouteStatus] = useState<Status | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
  const routeVersion = useRef(0);

  // Slicer & interactive BBox draw
  const [sliceMode, setSliceMode] = useState<SliceMode>("viewport");
  const [bufferKm, setBufferKm] = useState(5);
  const [drawingBBox, setDrawingBBox] = useState(false);
  const [drawnBounds, setDrawnBounds] = useState<Bounds | null>(null);
  const [sliceBusy, setSliceBusy] = useState(false);
  const [sliceStatus, setSliceStatus] = useState<Status>(NO_STATUS);

  // Recorder
  const [recordName, setRecordName] = useState("");
  const [recordNote, setRecordNote] = useState<Status | null>(null);

  const geo = useGeolocation(
    useCallback((position: LngLat, follow: boolean) => {
      if (follow) engineRef.current?.jumpTo(position, 13);
    }, []),
  );

  // Library classification
  const entries = data.library?.entries ?? EMPTY_ENTRIES;
  const { overlays, overlaySet, rasters, dems, basemaps } = useMemo(() => {
    const demEntries = entries.filter(entry => entry.role === "elevation-dem");
    const demSet = new Set(demEntries);
    const overlayEntries = entries.filter(entry => !demSet.has(entry) && (entry.format === "geojson" || OVERLAY_ROLES.has(entry.role ?? "")));
    const ovSet = new Set(overlayEntries);
    const mapEntries = entries.filter(entry => !demSet.has(entry) && !ovSet.has(entry));
    const vector = mapEntries.filter(entry => entry.role !== "terrain" && entry.role !== "imagery");
    return {
      overlays: overlayEntries,
      overlaySet: ovSet,
      rasters: vector.length ? mapEntries.filter(entry => entry.role === "terrain" || entry.role === "imagery") : [],
      dems: demEntries,
      basemaps: vector.length ? vector : mapEntries,
    };
  }, [entries]);
  const controls = useMemo(() => {
    const all: Record<string, LayerControl> = {};
    for (const entry of entries) all[entry.id] = overrides[entry.id] ?? defaultControl(entry, overlaySet.has(entry));
    return all;
  }, [entries, overlaySet, overrides]);
  const basemap = basemaps.find(entry => entry.id === basemapID) ?? null;

  const quickRegions = useMemo(() => deriveQuickRegions(basemaps, data.packs), [basemaps, data.packs]);
  const activeRegionID = useMemo(() => {
    if (basemapID && quickRegions.some(r => r.id === basemapID)) {
      if (!viewState || contains(quickRegions.find(r => r.id === basemapID)!.bounds, viewState.center)) {
        return basemapID;
      }
    }
    if (viewState) {
      const hit = quickRegions.find(region => contains(region.bounds, viewState.center));
      if (hit) return hit.id;
    }
    return basemapID;
  }, [basemapID, quickRegions, viewState]);
  const activeRegion = useMemo(
    () => quickRegions.find(region => region.id === activeRegionID) ?? null,
    [quickRegions, activeRegionID],
  );

  const selectView = useCallback((next: View) => {
    setLayersOpen(false);
    if (next !== "map") setInspection(null);
    if (next === "library" || next === "reference") {
      setDrawingBBox(false);
      setPickMode("");
    }
    setView(next);
  }, [setLayersOpen, setView]);

  const handleLayersOpenChange = useCallback((next: boolean) => {
    if (next) {
      setInspection(null);
      if (typeof window !== "undefined" && window.innerWidth < 768) setRouteOpen(false);
    }
    setLayersOpen(next);
  }, [setLayersOpen]);

  // Sync theme & units atoms into DOM attributes and MapEngine.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    engineRef.current?.setTheme(theme);
  }, [theme]);

  useLayoutEffect(() => {
    document.documentElement.dataset.units = units;
    engineRef.current?.setUnits(units);
  }, [units]);

  const demsRef = useRef(dems);
  const terrain3dRef = useRef(terrain3d);
  useLayoutEffect(() => {
    demsRef.current = dems;
    engineRef.current?.syncDemSources(dems);
  }, [dems]);

  useLayoutEffect(() => {
    document.documentElement.dataset.terrain3d = String(terrain3d);
    terrain3dRef.current = terrain3d;
    engineRef.current?.setTerrain3D(terrain3d);
  }, [terrain3d]);

  // Sync interactive BBox draw mode into MapEngine.
  const activeDraw = drawingBBox && (view === "map" || view === "trips");
  useLayoutEffect(() => {
    engineRef.current?.setDrawMode(activeDraw);
  }, [activeDraw]);

  // Keyboard shortcuts: / search, L layers, D theme, 1-4 views, Esc dismiss.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (isEditableTarget(event.target)) {
          (event.target as HTMLElement).blur();
          return;
        }
        if (qrTarget) return setQRTarget(null);
        if (view === "library" || view === "reference") return selectView("map");
        if (layersOpen) return setLayersOpen(false);
        if (legendOpen) return setLegendOpen(false);
        if (drawingBBox) return setDrawingBBox(false);
        if (pickMode) return setPickMode("");
        if (inspection) return setInspection(null);
        if (routeOpen && view === "map") return setRouteOpen(false);
        if (view !== "map") return selectView("map");
        return;
      }

      if (isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;

      switch (event.key) {
        case "/":
          event.preventDefault();
          selectView("map");
          requestAnimationFrame(() => searchInputRef.current?.focus());
          break;
        case "l":
        case "L":
          event.preventDefault();
          if (view !== "map" && view !== "trips") selectView("map");
          setLayersOpen(open => {
            if (!open) setInspection(null);
            return !open;
          });
          break;
        case "d":
        case "D":
          event.preventDefault();
          setTheme(current => (current === "day" ? "night" : "day"));
          break;
        case "1":
          event.preventDefault();
          selectView("map");
          break;
        case "2":
          event.preventDefault();
          selectView("trips");
          break;
        case "3":
          event.preventDefault();
          selectView("library");
          break;
        case "4":
          event.preventDefault();
          selectView("reference");
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [qrTarget, layersOpen, legendOpen, drawingBBox, pickMode, inspection, routeOpen, view, selectView, setQRTarget, setLayersOpen, setLegendOpen, setTheme]);

  // Engine lifecycle. Events read the latest handlers through a ref.
  const handlers = useRef<EngineEvents | null>(null);
  useLayoutEffect(() => {
    handlers.current = {
      ready: () => {
        setMapReady(true);
        setMapMessage("");
      },
      error: message => setMapMessage(message),
      view: setViewState,
      cursor: setCursor,
      click: (lngLat, inspected) => {
        if (pickMode === "start" || pickMode === "end") {
          const text = `${lngLat[0]}, ${lngLat[1]}`;
          if (pickMode === "start") setRouteStart(text);
          else setRouteEnd(text);
          setRouteStatus(NO_STATUS);
          setPickMode("");
          return;
        }
        if (pickMode === "waypoint") {
          setPickedWaypoint(lngLat);
          setWaypointStatus(NO_STATUS);
          setPickMode("");
          return;
        }
        if (inspected) {
          setLayersOpen(false);
          if (typeof window !== "undefined" && window.innerWidth < 768) setRouteOpen(false);
        }
        setInspection(inspected);
      },
      drawBBox: (bounds, complete) => {
        setDrawnBounds(bounds);
        if (complete) {
          setDrawingBBox(false);
          setSliceStatus(NO_STATUS);
        }
      },
    };
  });
  useEffect(() => {
    const container = mapContainer.current;
    if (!container) return;
    const engine = new MapEngine(container, {
      ready: () => handlers.current?.ready(),
      error: message => handlers.current?.error(message),
      view: state => handlers.current?.view(state),
      cursor: lngLat => handlers.current?.cursor(lngLat),
      click: (lngLat, inspected) => handlers.current?.click(lngLat, inspected),
      drawBBox: (bounds, complete) => handlers.current?.drawBBox(bounds, complete),
    });
    engineRef.current = engine;
    void probeGlyphs().then(setGlyphs);
    const warmChunks = setTimeout(() => {
      void loadLibraryView();
      void loadReferenceView();
    }, 120);
    return () => {
      clearTimeout(warmChunks);
      engine.destroy();
    };
  }, []);

  const mountBasemap = useCallback(async (entry: LibraryEntry) => {
    const engine = engineRef.current;
    if (!engine) return;
    setBasemapID(entry.id);
    setMapReady(false);
    setInspection(null);
    setMapMessage("Reading map archive…");
    try {
      await engine.mount({
        basemap: entry,
        basemapControl: controls[entry.id] ?? defaultControl(entry, false),
        rasters: rasters.map(raster => ({ entry: raster, control: controls[raster.id]! })),
        dems: demsRef.current,
        overlays: overlays.map(overlay => ({ entry: overlay, control: controls[overlay.id]! })),
        theme,
        glyphs: glyphs ?? null,
        units,
        terrain3d: terrain3dRef.current,
      });
    } catch (error) {
      setMapMessage(errorText(error, "Could not open the map archive."));
    }
  }, [controls, rasters, overlays, theme, glyphs, units]);

  const autoMounted = useRef(false);
  const syncedBasemapPack = useRef<string | null>(null);
  useEffect(() => {
    if (autoMounted.current || glyphs === undefined || !data.library) return;
    const first = basemaps[0];
    if (!first) return;
    autoMounted.current = true;
    void mountBasemap(first);
  }, [data.library, glyphs, basemaps, mountBasemap]);

  // If the operator deletes the currently mounted basemap archive, fall back cleanly.
  useEffect(() => {
    if (!data.library || !basemapID) return;
    if (!basemaps.some(entry => entry.id === basemapID)) {
      const next = basemaps[0];
      if (next) void mountBasemap(next);
      else setBasemapID(null);
    }
  }, [data.library, basemapID, basemaps, mountBasemap]);

  useEffect(() => {
    if (!basemapID || data.packs === null || syncedBasemapPack.current === basemapID) return;
    syncedBasemapPack.current = basemapID;
    const region = quickRegions.find(item => item.id === basemapID);
    if (region) setSearchPackID(region.packId);
  }, [basemapID, data.packs, quickRegions, setSearchPackID]);

  const handleRegionJump = useCallback((region: QuickRegion) => {
    syncedBasemapPack.current = region.basemap.id;
    setSearchPackID(region.packId);
    setPreview(null);
    setInspection(null);
    if (region.basemap.id !== basemapID) {
      void mountBasemap(region.basemap);
    } else {
      engineRef.current?.flyToBounds(region.bounds, 13.5, 36);
    }
  }, [basemapID, mountBasemap, setSearchPackID]);

  // Reference and catalog data can change from other clients; refresh on open.
  useEffect(() => {
    if (view === "reference") {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
        queryClient.invalidateQueries({ queryKey: queryKeys.discovery }),
        queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents }),
        queryClient.invalidateQueries({ queryKey: queryKeys.advisories }),
      ]);
    }
    if (view === "library") {
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    }
  }, [view, queryClient]);

  const handleCatalogAcquired = useCallback(() => {
    void invalidateApplianceQueries(queryClient);
  }, [queryClient]);

  const setControl = useCallback((entry: LibraryEntry, control: LayerControl) => {
    setOverrides(current => ({ ...current, [entry.id]: control }));
    const engine = engineRef.current;
    if (!engine) return;
    if (overlays.includes(entry)) engine.setOverlay(entry, control);
    else if (rasters.includes(entry)) engine.setRaster(entry, control);
    else if (entry.id === basemapID) {
      engine.setBasemapVisible(control.visible);
      engine.setBasemapOpacity(control.opacity);
    }
  }, [overlays, rasters, basemapID]);

  // Field sources mirror React state into MapLibre synchronously during commit.
  const setField = (id: Parameters<MapEngine["setField"]>[0], value: ReturnType<typeof featureCollection>) => engineRef.current?.setField(id, value);
  useLayoutEffect(() => setField("field-gpx", gpx?.data ?? featureCollection()), [gpx]);
  useLayoutEffect(() => setField("field-location", geo.position ? featureCollection([feature("Point", geo.position)]) : featureCollection()), [geo.position]);
  useLayoutEffect(() => setField("field-search", searchPin
    ? featureCollection([feature("Point", [searchPin.longitude, searchPin.latitude], { name: searchPin.name })])
    : featureCollection()), [searchPin]);
  useLayoutEffect(() => setField("field-inspect", inspection
    ? featureCollection([feature("Point", inspection.lngLat, { title: inspection.title })])
    : featureCollection()), [inspection]);
  useLayoutEffect(() => setField("field-route", route ? featureCollection([feature("LineString", route.geometry.coordinates)]) : featureCollection()), [route]);
  const routeStops = useMemo(() => {
    const stops = [];
    for (const [stop, text] of [["start", routeStart], ["end", routeEnd]] as const) {
      try {
        stops.push(feature("Point", parseLngLat(text, stop), { stop }));
      } catch {
        // Incomplete coordinates are simply not drawn.
      }
    }
    return featureCollection(stops);
  }, [routeStart, routeEnd]);
  useLayoutEffect(() => setField("field-route-stops", routeStops), [routeStops]);
  const recorded = useMemo(() => geo.breadcrumbs.map(point => [point.lon, point.lat] as LngLat), [geo.breadcrumbs]);
  useLayoutEffect(() => setField("field-recorded", featureCollection([
    ...(recorded.length >= 2 ? [feature("LineString", recorded)] : []),
    ...recorded.map(point => feature("Point", point)),
  ])), [recorded]);
  useLayoutEffect(() => setField("field-waypoints", featureCollection((data.waypoints ?? []).map(waypoint => feature("Point", [waypoint.lon, waypoint.lat], {
    id: waypoint.id, name: waypoint.name, notes: waypoint.notes, coords: `${waypoint.lat.toFixed(4)}, ${waypoint.lon.toFixed(4)}`,
  })))), [data.waypoints]);
  useLayoutEffect(() => setField("field-preview", preview ? featureCollection([bboxPolygon(preview.bounds, preview.title)]) : featureCollection()), [preview]);
  useLayoutEffect(() => {
    if (!drawnBounds) {
      setField("field-bbox", featureCollection());
      return;
    }
    const [w, s, e, n] = drawnBounds;
    setField("field-bbox", featureCollection([
      bboxPolygon(drawnBounds, "Drawn pack box"),
      feature("Point", [w, s]),
      feature("Point", [e, s]),
      feature("Point", [e, n]),
      feature("Point", [w, n]),
    ]));
  }, [drawnBounds]);

  const showPreview = useCallback((bounds: Bounds, title: string, fit: boolean) => {
    setPreview({ bounds, title });
    if (fit) engineRef.current?.fitBounds(bounds, 13.5, 48);
  }, []);

  // GPX
  const applyGPX = useCallback((xml: string, name: string) => {
    const parsed = parseGPX(xml);
    setGPX({ ...parsed, xml, name });
    setGPXStatus({ text: name, error: false });
    setTrackSaveName(name.replace(/\.gpx$/i, ""));
    setTrackStatus(NO_STATUS);
    engineRef.current?.fitBounds(parsed.bounds, 15, 36);
  }, []);

  async function openGPXFile(file: File) {
    const version = ++gpxVersion.current;
    setGPXStatus({ text: "Reading GPX…", error: false });
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose a GPX file up to 20 MiB.");
      const xml = await file.text();
      if (version !== gpxVersion.current) return;
      applyGPX(xml, file.name);
    } catch (error) {
      if (version !== gpxVersion.current) return;
      setGPXStatus({ text: errorText(error, "Could not read the GPX file.") + (gpx ? " The previous GPX is still displayed." : ""), error: true });
    }
  }

  const coverageNotice = useMemo(() => {
    if (!basemap) return "";
    const notices = [];
    const b = basemap.bounds;
    if (gpx && !(contains(b, [gpx.bounds[0], gpx.bounds[1]]) && contains(b, [gpx.bounds[2], gpx.bounds[3]]))) {
      notices.push("Some GPX coordinates are outside the selected map’s bounds.");
    }
    if (geo.position && !contains(b, geo.position)) notices.push("Your location is outside the selected map’s bounds.");
    return notices.join(" ");
  }, [basemap, gpx, geo.position]);

  const outsideCoverage = Boolean(basemap && viewState && !contains(basemap.bounds, viewState.center));

  // Routing
  async function submitRoute(startInput = routeStart, endInput = routeEnd) {
    let start: LngLat;
    let end: LngLat;
    try {
      start = parseLngLat(startInput, "Start");
      end = parseLngLat(endInput, "Destination");
    } catch (error) {
      setRouteStatus({ text: errorText(error, "Check the route coordinates."), error: true });
      return;
    }
    const version = ++routeVersion.current;
    setRouteBusy(true);
    setRouteStatus({ text: "Calculating local route…", error: false });
    try {
      const body = await api.route({
        costing,
        waypoints: [
          { longitude: start[0], latitude: start[1], name: "Start" },
          { longitude: end[0], latitude: end[1], name: "Destination" },
        ],
      });
      if (version !== routeVersion.current) return;
      setRoute(body);
      setRouteStatus(NO_STATUS);
      engineRef.current?.fitBounds(body.bounds, 14, 56);
    } catch (error) {
      if (version !== routeVersion.current) return;
      setRouteStatus({ text: errorText(error, "Local routing is unavailable."), error: true });
    } finally {
      if (version === routeVersion.current) setRouteBusy(false);
    }
  }

  function exportRouteGPX(): string {
    if (!route) return "";
    const xml = buildRouteGPX(route, `Talus ${route.costing} route`);
    const blob = new Blob([xml], { type: "application/gpx+xml" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `talus-${route.costing}-route.gpx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return xml;
  }

  function setRouteStop(stop: "start" | "end", lngLat: LngLat) {
    const text = `${lngLat[0].toFixed(5)}, ${lngLat[1].toFixed(5)}`;
    if (stop === "start") setRouteStart(text);
    else setRouteEnd(text);
    setInspection(null);
    setLayersOpen(false);
    setRouteOpen(true);
    selectView("map");
  }

  const routing = data.capabilities?.routing;
  const routeIdle = routing && !routing.available
    ? { text: routing.configured
      ? "Local Valhalla routing is unreachable. Map, search and GPX remain available."
      : "Local Valhalla routing is not configured. Map, search and GPX remain available.", error: false }
    : NO_STATUS;

  // Slicer
  const sliceTarget = useMemo<Bounds | null>(() => {
    if (sliceMode === "bbox") return drawnBounds;
    if (sliceMode === "corridor") {
      if (gpx) return bufferBounds(gpx.bounds, bufferKm);
      if (route) return bufferBounds(route.bounds, bufferKm);
      return null;
    }
    return viewState?.bounds ?? basemap?.bounds ?? null;
  }, [sliceMode, drawnBounds, gpx, route, bufferKm, viewState, basemap]);

  useEffect(() => {
    if (sliceMode === "corridor" && sliceTarget) setPreview(current => (current ? { ...current, bounds: sliceTarget } : current));
  }, [sliceMode, sliceTarget]);

  async function slicePack(name: string) {
    if (!name) return setSliceStatus({ text: "Name the trip pack first.", error: true });
    if (!basemap) return setSliceStatus({ text: "Open an installed regional basemap first.", error: true });
    if (!sliceTarget) {
      return setSliceStatus({
        text: sliceMode === "bbox" ? "Draw a bounding box on the map first." : "Load a GPX corridor or position the map first.",
        error: true,
      });
    }
    if (sliceMode !== "bbox") showPreview(sliceTarget, name, false);
    setSliceBusy(true);
    setSliceStatus({ text: "Slicing the regional map and place index…", error: false });
    try {
      const body = sliceMode === "corridor" && gpx
        ? { name, archiveId: basemap.id, gpx: gpx.xml, bufferKm }
        : { name, archiveId: basemap.id, bbox: sliceTarget };
      const pack = await slicePackMutation.mutateAsync(body);
      setSliceStatus({ text: `Created “${pack.name}” · ${pack.placeCount} places`, error: false });
    } catch (error) {
      setSliceStatus({ text: errorText(error, "Could not slice the trip pack."), error: true });
    } finally {
      setSliceBusy(false);
    }
  }

  // Waypoints & tracks
  async function createWaypoint(input: { name: string; coords: string; notes: string }) {
    if (!input.name) {
      setWaypointStatus({ text: "Enter a waypoint name.", error: true });
      return false;
    }
    try {
      const [lon, lat] = parseLngLat(input.coords, "Waypoint");
      await createWaypointMutation.mutateAsync({ name: input.name, lat, lon, notes: input.notes });
      setWaypointStatus({ text: `Saved “${input.name}” to the rig.`, error: false });
      setPickedWaypoint(null);
      return true;
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not save the waypoint."), error: true });
      return false;
    }
  }

  async function saveInspectedWaypoint(inspected: FeatureInspection): Promise<boolean> {
    const [lon, lat] = inspected.lngLat;
    const summary = inspected.rows.map(([k, v]) => `${k}: ${v}`).slice(0, 2).join(" · ");
    try {
      await createWaypointMutation.mutateAsync({
        name: inspected.title.slice(0, 120),
        lat,
        lon,
        notes: (summary || inspected.subtitle || "Map pin").slice(0, 280),
      });
      return true;
    } catch {
      setPickedWaypoint(inspected.lngLat);
      setView("trips");
      return false;
    }
  }

  async function pinSearchResult(match: SearchMatch) {
    try {
      await createWaypointMutation.mutateAsync({ name: match.name, lat: match.latitude, lon: match.longitude, notes: match.category || "Search pin" });
    } catch {
      // The waypoint form reports store errors; pins stay a quick action.
    }
  }

  async function deleteWaypoint(waypoint: Waypoint) {
    try {
      await deleteWaypointMutation.mutateAsync(waypoint.id);
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not delete the waypoint."), error: true });
    }
  }

  async function saveTrack(name: string, xml: string, onStatus: (status: Status) => void) {
    try {
      await createTrackMutation.mutateAsync({ name, gpx: xml });
      onStatus({ text: `Saved “${name}” to the rig.`, error: false });
    } catch (error) {
      onStatus({ text: errorText(error, "The rig track store is unavailable."), error: true });
    }
  }

  async function deleteTrack(track: Track) {
    try {
      await deleteTrackMutation.mutateAsync(track.id);
    } catch (error) {
      setTrackStatus({ text: errorText(error, "Could not delete the track."), error: true });
    }
  }

  // Recorder
  const recordedKm = pathKm(recorded);
  const recordStatus = recordNote ?? (geo.recording || geo.breadcrumbs.length
    ? { text: `${geo.recording ? "Recording" : "Recorded"} · ${geo.breadcrumbs.length} pt${geo.breadcrumbs.length === 1 ? "" : "s"} · ${formatDistance(recordedKm, units)}`, error: false }
    : NO_STATUS);

  function toggleRecording() {
    setRecordNote(null);
    if (!geo.recording && !recordName) setRecordName(`Field track ${new Date().toISOString().slice(0, 10)}`);
    geo.toggleRecording();
  }

  async function saveRecording(nameOverride?: string) {
    if (!geo.breadcrumbs.length) return;
    geo.stopRecording();
    const name = (nameOverride ?? recordName).trim() || `Field track ${new Date().toISOString().slice(0, 10)}`;
    setRecordName(name);
    const xml = buildGPX(name, geo.breadcrumbs);
    applyGPX(xml, `${name}.gpx`);
    const points = geo.breadcrumbs.length;
    await saveTrack(name, xml, status => setRecordNote(status.error ? status : { text: `Saved “${name}” · ${points} pts`, error: false }));
  }

  const expiredAdvisories = (data.advisories ?? []).filter(advisory => isAdvisoryExpired(advisory)).length;
  const accessVisible = overlays.some(entry => (entry.role === "land-management" || entry.role === "mvum") && controls[entry.id]?.visible);
  const credit = useMemo(() => {
    if (!mapReady || !basemap) return null;
    const parts: string[] = [];
    const seen = new Set<string>();
    const addCredit = (attr: string) => {
      if (!seen.has(attr)) {
        seen.add(attr);
        parts.push(attr);
      }
    };
    if (controls[basemap.id]?.visible !== false) addCredit(basemap.attribution);
    for (const raster of rasters) if (controls[raster.id]?.visible) addCredit(raster.attribution);
    if (!parts.length) parts.push(basemap.attribution);
    return { text: parts.join(" · "), href: basemap.source };
  }, [mapReady, basemap, rasters, controls]);

  const emptyMessage = data.library && basemaps.length === 0 ? "Import a PMTiles archive to start exploring." : "";
  const mapChrome = view === "map" || view === "trips";
  const drawnArea = useMemo(() => (drawnBounds ? boundsMetrics(drawnBounds) : null), [drawnBounds]);

  return (
    <div data-active-view={view} className="relative h-full w-full overflow-hidden bg-[var(--map-bg)]">
      <LiquidGlassDefs />
      <Rail view={view} onView={selectView} health={rigHealth(data.capabilities, data.libraryError)} expiredAdvisories={expiredAdvisories} />
      <main className="relative h-full w-full overflow-hidden bg-[var(--map-bg)]">
        <div
          id="map"
          ref={mapContainer}
          data-picking={String(Boolean(pickMode))}
          data-drawing-bbox={String(activeDraw)}
          className={cx("absolute inset-0", (pickMode || activeDraw) && "[&_canvas]:cursor-crosshair")}
        />

        {/* Floating Apple Maps Top-Left Search Capsule & Directions Sheet */}
        {view === "map" && (
          <div className="pointer-events-auto absolute left-3 top-3 z-30 flex w-[calc(100vw-76px)] flex-col gap-2.5 sm:left-4 sm:top-3.5 sm:w-[336px] lg:w-[300px] xl:w-[348px]">
            <SearchOmnibox
              capability={data.capabilities?.search}
              packs={data.packs}
              packID={searchPackID}
              activeRegionLabel={activeRegion?.label ?? null}
              onPackIDChange={setSearchPackID}
              inputRef={searchInputRef}
              getViewBounds={() => viewState?.bounds ?? null}
              onSelect={match => {
                setSearchPin(match);
                engineRef.current?.jumpTo([match.longitude, match.latitude], 13.2);
              }}
              onRouteStop={(stop, match) => setRouteStop(stop, [match.longitude, match.latitude])}
              onPin={pinSearchResult}
              routeOpen={routeOpen}
              onToggleRoute={() => {
                const next = !routeOpen;
                if (next && typeof window !== "undefined" && window.innerWidth < 768) {
                  setLayersOpen(false);
                  setInspection(null);
                }
                setRouteOpen(next);
              }}
            />
            {routeOpen && (
              <RoutePanel
                costing={costing}
                onCosting={setCosting}
                units={units}
                start={routeStart}
                end={routeEnd}
                onStart={setRouteStart}
                onEnd={setRouteEnd}
                pickMode={pickMode}
                onPick={setPickMode}
                onSubmit={submitRoute}
                onSwap={() => {
                  setRouteStart(routeEnd);
                  setRouteEnd(routeStart);
                }}
                onClear={() => {
                  routeVersion.current++;
                  setRoute(null);
                  setRouteBusy(false);
                  setRouteStatus(NO_STATUS);
                }}
                onExportGPX={exportRouteGPX}
                onSlice={() => {
                  setSliceMode(gpx || route ? "corridor" : "viewport");
                  selectView("trips");
                }}
                onClose={() => setRouteOpen(false)}
                busy={routeBusy}
                status={routeStatus ?? routeIdle}
                route={route}
                disclaimer={route?.disclaimer || routing?.disclaimer || DEFAULT_DISCLAIMER}
              />
            )}
          </div>
        )}

        {/* Top-Right Region Pill + Apple Maps Vertical Glass Tool Stack */}
        {mapChrome && (
          <div className="pointer-events-auto absolute right-3 top-3 z-30 sm:right-4 sm:top-3.5">
            <LayersPopover
              basemaps={basemaps}
              rasters={rasters}
              dems={dems}
              overlays={overlays}
              activeBasemap={basemapID}
              viewBounds={viewState?.bounds ?? null}
              controls={controls}
              open={layersOpen}
              onOpenChange={handleLayersOpenChange}
              onDismissInspector={() => setInspection(null)}
              onSelectBasemap={entry => void mountBasemap(entry)}
              onControl={setControl}
              emptyMessage={emptyMessage}
              regions={quickRegions}
              activeRegionID={activeRegionID}
              onSelectRegion={handleRegionJump}
              theme={theme}
              onTheme={setTheme}
              terrain3d={terrain3d}
              onTerrain3d={setTerrain3d}
              locate={{ pending: geo.pending, active: Boolean(geo.position), onLocate: geo.locate, onClear: geo.clear }}
              follow={{ active: geo.follow, onToggle: geo.toggleFollow }}
            />
          </div>
        )}

        {/* Floating status pills gracefully centered below the top Apple Capsule Nav */}
        {mapChrome ? (
          <div
            className={cx(
              "pointer-events-none absolute top-[62px] z-20 flex max-w-[min(460px,calc(100vw-112px))] -translate-x-1/2 flex-col items-center gap-1.5 max-sm:top-[58px]",
              view === "trips" ? "left-1/2 sm:left-[calc(50%+192px)]" : "left-1/2",
            )}
          >
            <p id="map-message" role="status" hidden={!(mapMessage || data.libraryError || emptyMessage)} className="glass-capsule pointer-events-auto m-0 px-3.5 py-1.5 text-[12px] font-medium text-fg">
              {data.libraryError || mapMessage || emptyMessage}
            </p>
            {(activeDraw || drawnBounds) && (
              <div id="bbox-draw-banner" role="status" className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]">
                <span className="num min-w-0 truncate text-fg">
                  {activeDraw && !drawnArea
                    ? "Drag on the map to select pack bounds"
                    : drawnArea
                      ? <>Selected box · <strong className="font-semibold text-accent">{formatBoxSummary(drawnArea, units)}</strong></>
                      : "Bounding box ready"}
                </span>
                {activeDraw ? (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => setDrawingBBox(false)}>Done</button>
                ) : (
                  <>
                    <button type="button" className="btn btn-sm" onClick={() => setDrawingBBox(true)}>Redraw</button>
                    <button
                      type="button"
                      className="btn btn-sm btn-subtle"
                      onClick={() => {
                        setDrawnBounds(null);
                        setDrawingBBox(false);
                      }}
                    >
                      Clear
                    </button>
                  </>
                )}
              </div>
            )}
            {preview && (
              <div id="preview-banner" role="status" className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]">
                <span id="preview-banner-text" className="min-w-0 truncate"><strong className="font-semibold text-fg">{preview.title}</strong></span>
                <button id="preview-banner-dismiss" type="button" className="btn btn-sm" onClick={() => setPreview(null)}>Clear</button>
              </div>
            )}
            <p id="coverage-banner" role="status" hidden={!outsideCoverage} className="glass-capsule pointer-events-auto m-0 px-3.5 py-1.5 text-[12px] font-medium text-warn-fg">
              Outside installed coverage · Local tiles stop at the boundary
            </p>
          </div>
        ) : (
          <div className="pointer-events-none sr-only" aria-hidden="true">
            <p id="map-message" hidden />
            <p id="coverage-banner" hidden />
          </div>
        )}

        {mapChrome && inspection && (
          <FeatureInspector
            inspection={inspection}
            units={units}
            onClose={() => setInspection(null)}
            onRouteTo={lngLat => setRouteStop("end", lngLat)}
            onSaveWaypoint={saveInspectedWaypoint}
          />
        )}

        {credit && (
          <a id="credit" href={credit.href} title={credit.text} className="absolute bottom-2 right-4 z-10 max-w-[min(340px,32%)] truncate rounded-full bg-panel-heavy px-2.5 py-0.5 text-[11px] text-fg-2 backdrop-blur-md hover:text-fg max-lg:hidden">
            {credit.text}
          </a>
        )}
        {!credit && <span id="credit" hidden />}

        {mapChrome && (
          <FieldHud
            hidden={view === "trips"}
            shifted={view === "trips"}
            coords={cursor ?? viewState?.center ?? null}
            zoom={viewState?.zoom ?? null}
            units={units}
            onUnits={setUnits}
            locateStatus={geo.status}
            coverageNotice={coverageNotice}
            accessVisible={accessVisible}
            legendOpen={legendOpen}
            onToggleLegend={() => setLegendOpen(!legendOpen)}
            recorder={{
              recording: geo.recording,
              points: geo.breadcrumbs.length,
              km: recordedKm,
              name: recordName,
              onName: setRecordName,
              onToggle: toggleRecording,
              onSave: saveRecording,
              onDiscard: () => {
                setRecordNote(null);
                geo.discardRecording();
              },
              status: recordStatus,
            }}
          />
        )}

        {view === "trips" && (
          <TripsPanel
            onClose={() => {
              setDrawingBBox(false);
              selectView("map");
            }}
            slicer={{
              mode: sliceMode,
              onMode: mode => {
                setSliceMode(mode);
                setSliceStatus(NO_STATUS);
                if (mode === "bbox") {
                  setPickMode("");
                  setDrawingBBox(!drawnBounds);
                } else {
                  setDrawingBBox(false);
                }
              },
              bufferKm,
              onBuffer: setBufferKm,
              drawingBBox: activeDraw,
              drawnBounds,
              onToggleDraw: () => {
                setPickMode("");
                setDrawingBBox(!activeDraw);
              },
              onClearDraw: () => {
                setDrawnBounds(null);
                setDrawingBBox(true);
              },
              target: sliceTarget,
              targetHint: sliceMode === "bbox"
                ? "Drag a rectangle on the map to select your trip pack bounds."
                : sliceMode === "corridor"
                  ? "Open a GPX track or plan a route to slice a buffered corridor."
                  : "Open a regional basemap to choose an area.",
              onPreview: () => {
                if (!sliceTarget) {
                  return setSliceStatus({
                    text: sliceMode === "bbox" ? "Draw a bounding box on the map before previewing." : "Load a GPX track or open a map view before previewing.",
                    error: true,
                  });
                }
                setSliceStatus(NO_STATUS);
                if (sliceMode === "bbox") engineRef.current?.fitBounds(sliceTarget, 13.5, 48);
                else showPreview(sliceTarget, "Pack slice preview", true);
              },
              onSlice: slicePack,
              busy: sliceBusy,
              status: sliceStatus,
              packs: data.packs,
              onShowPack: pack => showPreview(pack.bounds, pack.name || pack.id, true),
              onShowPackQR: (pack, manifestURL) => setQRTarget({
                title: pack.name || pack.id,
                subtitle: `Offline trip pack manifest · ${pack.placeCount} places`,
                urls: [{ label: "Manifest", url: manifestURL }],
              }),
              onDeletePack: async (pack, token) => {
                const res = await deletePackMutation.mutateAsync({ id: pack.id, token });
                if (searchPackID === pack.id) setSearchPackID("");
                return res;
              },
            }}
            waypoints={{
              waypoints: data.waypoints,
              picked: pickedWaypoint,
              picking: pickMode === "waypoint",
              onPick: () => {
                setDrawingBBox(false);
                setPickMode(pickMode === "waypoint" ? "" : "waypoint");
              },
              onCreate: createWaypoint,
              onFly: waypoint => engineRef.current?.jumpTo([waypoint.lon, waypoint.lat], 13.4),
              onRouteTo: waypoint => setRouteStop("end", [waypoint.lon, waypoint.lat]),
              onDelete: deleteWaypoint,
              status: waypointStatus,
            }}
            tracks={{
              gpxName: gpx?.name ?? null,
              gpxStatus,
              onFile: file => void openGPXFile(file),
              onFocus: () => gpx && engineRef.current?.fitBounds(gpx.bounds, 15, 36),
              onClear: () => {
                gpxVersion.current++;
                setGPX(null);
                setGPXStatus(NO_STATUS);
                setTrackStatus(NO_STATUS);
              },
              saveName: trackSaveName,
              onSaveName: setTrackSaveName,
              onSave: () => gpx && void saveTrack(trackSaveName.trim() || "Saved GPX track", gpx.xml, setTrackStatus),
              saveStatus: trackStatus,
              tracks: data.tracks,
              onLoad: track => {
                try {
                  applyGPX(track.gpx, track.name);
                } catch (error) {
                  setTrackStatus({ text: errorText(error, "Could not display the track."), error: true });
                }
              },
              onDelete: deleteTrack,
            }}
          />
        )}

        {view === "library" && (
          <Suspense fallback={<div className="absolute inset-0 z-30 bg-bg" aria-busy="true" />}>
            <LibraryView
              entries={entries}
              unavailable={data.library?.unavailable.length ?? 0}
              collections={data.collections?.collections ?? null}
              activeCollection={data.collections?.active}
              catalog={data.catalog}
              drawnBounds={drawnBounds}
              onStartBBoxDraw={() => {
                selectView("map");
                setSliceMode("bbox");
                setPickMode("");
                setDrawingBBox(true);
              }}
              onPreview={(bounds, title) => {
                selectView("map");
                showPreview(bounds, title, true);
              }}
              onAcquired={handleCatalogAcquired}
              onClose={() => selectView("map")}
            />
          </Suspense>
        )}

        {view === "reference" && (
          <Suspense fallback={<div className="absolute inset-0 z-30 bg-bg" aria-busy="true" />}>
            <ReferenceView
              advisories={data.advisories}
              documents={data.documents}
              discovery={data.discovery}
              capabilities={data.capabilities}
              onShowQR={setQRTarget}
              onClose={() => selectView("map")}
            />
          </Suspense>
        )}

        {qrTarget && <QrModal target={qrTarget} onClose={() => setQRTarget(null)} />}
      </main>
    </div>
  );
}
