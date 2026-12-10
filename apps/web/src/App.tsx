import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { probeGlyphs, useApplianceData } from "./app/useApplianceData";
import { useGeolocation } from "./app/useGeolocation";
import { FeatureInspector } from "./components/FeatureInspector";
import { FieldHud } from "./components/FieldHud";
import { RoutePanel, SearchOmnibox, type PickMode } from "./components/Cockpit";
import { LayersPopover, Legend } from "./components/LayersPopover";
import { LibraryView } from "./components/LibraryView";
import { QrModal, type QRTarget } from "./components/QrModal";
import { Rail, type Health, type View } from "./components/Rail";
import { ReferenceView } from "./components/ReferenceView";
import { TripsPanel, type SliceMode } from "./components/TripsPanel";
import { cx } from "./components/ui";
import { api, isAdvisoryExpired, type Bounds, type Capabilities, type Costing, type LibraryEntry, type LngLat, type RouteResponse, type SearchMatch, type Track, type Waypoint } from "./lib/api";
import type { Glyphs, Theme } from "./lib/cartography";
import { bboxPolygon, boundsMetrics, bufferBounds, contains, feature, featureCollection, formatAreaKm2, parseLngLat, pathKm } from "./lib/geo";
import { buildGPX, parseGPX, type ParsedGPX } from "./lib/gpx";
import type { FeatureInspection } from "./lib/inspector";
import { MapEngine, type EngineEvents, type LayerControl, type ViewState } from "./map/engine";

const THEME_KEY = "talus-theme";
const OVERLAY_ROLES = new Set(["land-management", "mvum", "contours"]);
const NO_STATUS = { text: "", error: false };
const DEFAULT_DISCLAIMER = "OpenStreetMap routing does not enforce USFS MVUM designations, seasonal open dates, vehicle width or clearance classes, or emergency closures.";

function readTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "night" ? "night" : "day";
  } catch {
    return "day";
  }
}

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

interface LoadedGPX extends ParsedGPX {
  xml: string;
  name: string;
}

type Status = { text: string; error: boolean };
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export function App() {
  const { data, refreshLibrary, refreshPacks, refreshWaypoints, refreshTracks, refreshReference, refreshCatalog } = useApplianceData();
  const [view, setView] = useState<View>("map");
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [glyphs, setGlyphs] = useState<Glyphs | null | undefined>(undefined);
  const [qrTarget, setQRTarget] = useState<QRTarget | null>(null);

  // Map
  const mapContainer = useRef<HTMLDivElement>(null);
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
  const [legendOpen, setLegendOpen] = useState(false);

  // Field data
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
  const entries = data.library?.entries ?? [];
  const { overlays, rasters, basemaps } = useMemo(() => {
    const overlayEntries = entries.filter(entry => entry.format === "geojson" || OVERLAY_ROLES.has(entry.role ?? ""));
    const mapEntries = entries.filter(entry => !overlayEntries.includes(entry));
    const vector = mapEntries.filter(entry => entry.role !== "terrain" && entry.role !== "imagery");
    return {
      overlays: overlayEntries,
      rasters: vector.length ? mapEntries.filter(entry => entry.role === "terrain" || entry.role === "imagery") : [],
      basemaps: vector.length ? vector : mapEntries,
    };
  }, [entries]);
  const controls = useMemo(() => {
    const all: Record<string, LayerControl> = {};
    for (const entry of entries) all[entry.id] = overrides[entry.id] ?? defaultControl(entry, overlays.includes(entry));
    return all;
  }, [entries, overlays, overrides]);
  const basemap = basemaps.find(entry => entry.id === basemapID) ?? null;

  // Theme
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Private browsing; the choice still applies to this session.
    }
    engineRef.current?.setTheme(theme);
  }, [theme]);

  // Sync interactive BBox draw mode into MapEngine.
  const activeDraw = drawingBBox && (view === "map" || view === "trips");
  useLayoutEffect(() => {
    engineRef.current?.setDrawMode(activeDraw);
  }, [activeDraw]);

  // Engine lifecycle. Events read the latest handlers through a ref.
  const handlers = useRef<EngineEvents | null>(null);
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
    return () => engine.destroy();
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
        overlays: overlays.map(overlay => ({ entry: overlay, control: controls[overlay.id]! })),
        theme,
        glyphs: glyphs ?? null,
      });
    } catch (error) {
      setMapMessage(errorText(error, "Could not open the map archive."));
    }
  }, [controls, rasters, overlays, theme, glyphs]);

  const autoMounted = useRef(false);
  useEffect(() => {
    if (autoMounted.current || glyphs === undefined || !data.library) return;
    const first = basemaps[0];
    if (!first) return;
    autoMounted.current = true;
    void mountBasemap(first);
  }, [data.library, glyphs, basemaps, mountBasemap]);

  // Reference and catalog data can change from other clients; refresh on open.
  useEffect(() => {
    if (view === "reference") void refreshReference();
    if (view === "library") void refreshCatalog();
  }, [view, refreshReference, refreshCatalog]);

  const handleCatalogAcquired = useCallback(() => {
    void Promise.all([refreshLibrary(), refreshCatalog(), refreshPacks(), refreshReference()]);
  }, [refreshLibrary, refreshCatalog, refreshPacks, refreshReference]);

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

  function setRouteStop(stop: "start" | "end", lngLat: LngLat) {
    const text = `${lngLat[0].toFixed(5)}, ${lngLat[1].toFixed(5)}`;
    if (stop === "start") setRouteStart(text);
    else setRouteEnd(text);
    setRouteOpen(true);
    setView("map");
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
      const pack = await api.slicePack(body);
      setSliceStatus({ text: `Created “${pack.name}” · ${pack.placeCount} places`, error: false });
      await refreshPacks();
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
      await api.createWaypoint({ name: input.name, lat, lon, notes: input.notes });
      setWaypointStatus({ text: `Saved “${input.name}” to the rig.`, error: false });
      setPickedWaypoint(null);
      await refreshWaypoints();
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
      await api.createWaypoint({
        name: inspected.title.slice(0, 120),
        lat,
        lon,
        notes: (summary || inspected.subtitle || "Map pin").slice(0, 280),
      });
      await refreshWaypoints();
      return true;
    } catch {
      setPickedWaypoint(inspected.lngLat);
      setView("trips");
      return false;
    }
  }

  async function pinSearchResult(match: SearchMatch) {
    try {
      await api.createWaypoint({ name: match.name, lat: match.latitude, lon: match.longitude, notes: match.category || "Search pin" });
      await refreshWaypoints();
    } catch {
      // The waypoint form reports store errors; pins stay a quick action.
    }
  }

  async function deleteWaypoint(waypoint: Waypoint) {
    try {
      await api.deleteWaypoint(waypoint.id);
      await refreshWaypoints();
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not delete the waypoint."), error: true });
    }
  }

  async function saveTrack(name: string, xml: string, onStatus: (status: Status) => void) {
    try {
      await api.createTrack({ name, gpx: xml });
      onStatus({ text: `Saved “${name}” to the rig.`, error: false });
      await refreshTracks();
    } catch (error) {
      onStatus({ text: errorText(error, "The rig track store is unavailable."), error: true });
    }
  }

  async function deleteTrack(track: Track) {
    try {
      await api.deleteTrack(track.id);
      await refreshTracks();
    } catch (error) {
      setTrackStatus({ text: errorText(error, "Could not delete the track."), error: true });
    }
  }

  // Recorder
  const recordedKm = pathKm(recorded);
  const recordStatus = recordNote ?? (geo.recording || geo.breadcrumbs.length
    ? { text: `${geo.recording ? "Recording" : "Recorded"} · ${geo.breadcrumbs.length} pt${geo.breadcrumbs.length === 1 ? "" : "s"} · ${recordedKm.toFixed(2)} km`, error: false }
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
    if (controls[basemap.id]?.visible !== false) parts.push(basemap.attribution);
    for (const raster of rasters) if (controls[raster.id]?.visible && !parts.includes(raster.attribution)) parts.push(raster.attribution);
    if (!parts.length) parts.push(basemap.attribution);
    return { text: parts.join(" · "), href: basemap.source };
  }, [mapReady, basemap, rasters, controls]);

  const emptyMessage = data.library && basemaps.length === 0 ? "Import a PMTiles archive to start exploring." : "";
  const mapChrome = view === "map" || view === "trips";
  const drawnArea = useMemo(() => (drawnBounds ? boundsMetrics(drawnBounds) : null), [drawnBounds]);

  return (
    <div className="flex h-full">
      <Rail view={view} onView={setView} health={rigHealth(data.capabilities, data.libraryError)} expiredAdvisories={expiredAdvisories} />
      <main className="relative min-w-0 flex-1 overflow-hidden bg-[var(--map-bg)]">
        <div
          id="map"
          ref={mapContainer}
          data-picking={String(Boolean(pickMode))}
          data-drawing-bbox={String(activeDraw)}
          className={cx("absolute inset-0", (pickMode || activeDraw) && "[&_canvas]:cursor-crosshair")}
        />

        {view === "map" && (
          <div className="absolute left-3 top-3 z-20 flex w-[min(392px,calc(100%-112px))] flex-col gap-2 max-sm:w-[calc(100%-24px)] max-sm:top-16">
            <SearchOmnibox
              capability={data.capabilities?.search}
              packs={data.packs}
              getViewBounds={() => viewState?.bounds ?? null}
              onSelect={match => {
                setSearchPin(match);
                engineRef.current?.jumpTo([match.longitude, match.latitude], 13.2);
              }}
              onRouteStop={(stop, match) => setRouteStop(stop, [match.longitude, match.latitude])}
              onPin={pinSearchResult}
              routeOpen={routeOpen}
              onToggleRoute={() => setRouteOpen(!routeOpen)}
            />
            {routeOpen && (
              <RoutePanel
                costing={costing}
                onCosting={setCosting}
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
                onSlice={() => {
                  setSliceMode(gpx || route ? "corridor" : "viewport");
                  setView("trips");
                }}
                busy={routeBusy}
                status={routeStatus ?? routeIdle}
                route={route}
                disclaimer={route?.disclaimer || routing?.disclaimer || DEFAULT_DISCLAIMER}
              />
            )}
          </div>
        )}

        {mapChrome && (
          <div className="absolute right-3 top-3 z-20">
            <LayersPopover
              basemaps={basemaps}
              rasters={rasters}
              overlays={overlays}
              activeBasemap={basemapID}
              controls={controls}
              onSelectBasemap={entry => void mountBasemap(entry)}
              onControl={setControl}
              emptyMessage={emptyMessage}
            />
          </div>
        )}

        <div className={cx(
          "pointer-events-none absolute top-3 z-10 flex w-[min(460px,calc(100%-24px))] -translate-x-1/2 flex-col items-center gap-2 max-sm:top-[118px] lg:w-[min(460px,calc(100%-860px))]",
          view === "trips" ? "left-1/2 sm:left-[calc(50%+200px)]" : "left-1/2",
        )}>
          <p id="map-message" role="status" hidden={!(mapMessage || data.libraryError || emptyMessage)} className="float-panel pointer-events-auto m-0 px-3 py-2 text-[12.5px]">
            {data.libraryError || mapMessage || emptyMessage}
          </p>
          {(activeDraw || drawnBounds) && (
            <div id="bbox-draw-banner" role="status" className="float-panel pointer-events-auto flex items-center gap-2 border-warn px-3 py-1.5 text-[12px]">
              <span className="num min-w-0 truncate">
                {activeDraw && !drawnArea
                  ? "Drag on the map to draw a pack bounding box"
                  : drawnArea
                    ? <>Selected box · <strong className="font-semibold">{formatAreaKm2(drawnArea.areaKm2)}</strong> ({drawnArea.widthKm.toFixed(1)} × {drawnArea.heightKm.toFixed(1)} km)</>
                    : "Bounding box ready"}
              </span>
              {activeDraw ? (
                <button type="button" className="btn btn-sm" onClick={() => setDrawingBBox(false)}>Done</button>
              ) : (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => setDrawingBBox(true)}>Redraw</button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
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
            <div id="preview-banner" role="status" className="float-panel pointer-events-auto flex items-center gap-2 border-accent px-3 py-1.5 text-[12px]">
              <span id="preview-banner-text" className="min-w-0 truncate"><strong className="font-semibold">{preview.title}</strong></span>
              <button id="preview-banner-dismiss" type="button" className="btn btn-sm" onClick={() => setPreview(null)}>Clear</button>
            </div>
          )}
          <p id="coverage-banner" role="status" hidden={!outsideCoverage} className="float-panel pointer-events-auto m-0 border-warn px-3 py-1.5 text-[12px] font-medium text-warn">
            Outside installed coverage. Local map tiles stop at the boundary.
          </p>
        </div>

        {mapChrome && inspection && (
          <FeatureInspector
            inspection={inspection}
            onClose={() => setInspection(null)}
            onRouteTo={lngLat => setRouteStop("end", lngLat)}
            onSaveWaypoint={saveInspectedWaypoint}
          />
        )}

        {mapChrome && accessVisible && (
          <div className="absolute bottom-[92px] left-3 z-10 flex flex-col items-start gap-2 sm:bottom-3">
            {legendOpen && (
              <div id="access-legend-card" className="float-panel w-[min(300px,calc(100vw-80px))] p-3">
                <Legend compact />
                <p className="m-0 mt-2 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
                  Land status and MVUM are dated context, not legal-access guidance. Check current travel maps and closure orders.
                </p>
              </div>
            )}
            <button id="access-legend" type="button" aria-expanded={legendOpen} onClick={() => setLegendOpen(!legendOpen)} className="float-panel flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-semibold text-fg-2">
              <span className="flex -space-x-0.5">
                {["#d49a2a", "#2d7d4c", "#b8331d"].map(color => <i key={color} className="h-2.5 w-2.5 rounded-full ring-2 ring-[var(--panel-solid)]" style={{ background: color }} />)}
              </span>
              Map key
            </button>
          </div>
        )}

        {credit && (
          <a id="credit" href={credit.href} title={credit.text} className="absolute bottom-1.5 right-2 z-10 max-w-[min(340px,28%)] truncate rounded-md bg-panel px-2 py-0.5 text-[10px] text-fg-3 hover:text-fg">
            {credit.text}
          </a>
        )}
        {!credit && <a id="credit" hidden />}

        {mapChrome && (
          <FieldHud
            hidden={view === "trips"}
            shifted={view === "trips"}
            coords={cursor ?? viewState?.center ?? null}
            zoom={viewState?.zoom ?? null}
            theme={theme}
            onTheme={setTheme}
            locate={{ pending: geo.pending, active: Boolean(geo.position), onLocate: geo.locate, onClear: geo.clear, status: geo.status, coverage: coverageNotice }}
            follow={{ active: geo.follow, onToggle: geo.toggleFollow }}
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
              setView("map");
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
          <LibraryView
            entries={entries}
            unavailable={data.library?.unavailable.length ?? 0}
            collections={data.collections?.collections ?? null}
            activeCollection={data.collections?.active}
            catalog={data.catalog}
            onPreview={(bounds, title) => {
              setView("map");
              showPreview(bounds, title, true);
            }}
            onAcquired={handleCatalogAcquired}
            onClose={() => setView("map")}
          />
        )}

        {view === "reference" && (
          <ReferenceView
            advisories={data.advisories}
            documents={data.documents}
            discovery={data.discovery}
            capabilities={data.capabilities}
            onShowQR={setQRTarget}
            onClose={() => setView("map")}
          />
        )}

        {qrTarget && <QrModal target={qrTarget} onClose={() => setQRTarget(null)} />}
      </main>
    </div>
  );
}
