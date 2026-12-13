import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { SliceMode } from "@/features/trips/TripsPanel";
import type { MapEngine, ViewState } from "./engine";
import type { RecorderView } from "./FieldHud";
import type { useGeolocation } from "./useGeolocation";
import {
  api,
  type Bounds,
  type Capability,
  type Costing,
  type LibraryEntry,
  type LngLat,
  type Pack,
  type RouteResponse,
  type SearchMatch,
  type Track,
  type Waypoint,
} from "@/lib/api";
import type { Theme } from "@/lib/cartography";
import {
  bboxPolygon,
  boundsMetrics,
  bufferBounds,
  feature,
  featureCollection,
  formatDistance,
  parseLngLat,
  pathKm,
  type Units,
} from "@/lib/geo";
import { buildGPX, buildRouteGPX, parseGPX, type ParsedGPX } from "@/lib/gpx";
import type { FeatureInspection } from "@/lib/inspector";
import {
  useCreateTrackMutation,
  useCreateWaypointMutation,
  useDeletePackMutation,
  useDeleteTrackMutation,
  useDeleteWaypointMutation,
  useSlicePackMutation,
} from "@/lib/queries";

export interface LoadedGPX extends ParsedGPX {
  xml: string;
  name: string;
}

export type Status = { text: string; error: boolean };
export const NO_STATUS: Status = { text: "", error: false };
export const DEFAULT_DISCLAIMER =
  "OpenStreetMap routing does not enforce USFS MVUM designations, seasonal open dates, vehicle width or clearance classes, or emergency closures.";

export const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

export function useRouteController(
  engineRef: RefObject<MapEngine | null>,
  routing: Capability | undefined,
  onFocusMapForRoute: () => void,
) {
  const [routeOpen, setRouteOpen] = useState(false);
  const [costing, setCosting] = useState<Costing>("auto");
  const [routeStart, setRouteStart] = useState("");
  const [routeEnd, setRouteEnd] = useState("");
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const [routeStatus, setRouteStatus] = useState<Status | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
  const routeVersion = useRef(0);

  const submitRoute = useCallback(async (startInput = routeStart, endInput = routeEnd) => {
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
  }, [costing, engineRef, routeEnd, routeStart]);

  const exportRouteGPX = useCallback((): string => {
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
  }, [route]);

  const setRouteStop = useCallback((stop: "start" | "end", lngLat: LngLat) => {
    const text = `${lngLat[0].toFixed(5)}, ${lngLat[1].toFixed(5)}`;
    if (stop === "start") setRouteStart(text);
    else setRouteEnd(text);
    setRouteOpen(true);
    onFocusMapForRoute();
  }, [onFocusMapForRoute]);

  const swapStops = useCallback(() => {
    setRouteStart(routeEnd);
    setRouteEnd(routeStart);
  }, [routeEnd, routeStart]);

  const clearRoute = useCallback(() => {
    routeVersion.current++;
    setRoute(null);
    setRouteBusy(false);
    setRouteStatus(NO_STATUS);
  }, []);

  const routeIdle: Status = routing && !routing.available
    ? {
        text: routing.configured
          ? "Local Valhalla routing is unreachable. Map, search and GPX remain available."
          : "Local Valhalla routing is not configured. Map, search and GPX remain available.",
        error: false,
      }
    : NO_STATUS;

  return {
    routeOpen,
    setRouteOpen,
    costing,
    setCosting,
    routeStart,
    setRouteStart,
    routeEnd,
    setRouteEnd,
    route,
    routeBusy,
    setRouteStatus,
    effectiveStatus: routeStatus ?? routeIdle,
    disclaimer: route?.disclaimer || routing?.disclaimer || DEFAULT_DISCLAIMER,
    submitRoute,
    exportRouteGPX,
    setRouteStop,
    swapStops,
    clearRoute,
  };
}

export function useGpxTrackController(engineRef: RefObject<MapEngine | null>) {
  const createTrackMutation = useCreateTrackMutation();
  const deleteTrackMutation = useDeleteTrackMutation();
  const [gpx, setGPX] = useState<LoadedGPX | null>(null);
  const [gpxStatus, setGPXStatus] = useState<Status>(NO_STATUS);
  const [trackSaveName, setTrackSaveName] = useState("");
  const [trackStatus, setTrackStatus] = useState<Status>(NO_STATUS);
  const gpxVersion = useRef(0);

  const applyGPX = useCallback((xml: string, name: string) => {
    const parsed = parseGPX(xml);
    setGPX({ ...parsed, xml, name });
    setGPXStatus({ text: name, error: false });
    setTrackSaveName(name.replace(/\.gpx$/i, ""));
    setTrackStatus(NO_STATUS);
    engineRef.current?.fitBounds(parsed.bounds, 15, 36);
  }, [engineRef]);

  const openGPXFile = useCallback(async (file: File) => {
    const version = ++gpxVersion.current;
    setGPXStatus({ text: "Reading GPX…", error: false });
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose a GPX file up to 20 MiB.");
      const xml = await file.text();
      if (version !== gpxVersion.current) return;
      applyGPX(xml, file.name);
    } catch (error) {
      if (version !== gpxVersion.current) return;
      const suffix = gpx ? " The previous GPX is still displayed." : "";
      setGPXStatus({ text: errorText(error, "Could not read the GPX file.") + suffix, error: true });
    }
  }, [applyGPX, gpx]);

  const clearGPX = useCallback(() => {
    gpxVersion.current++;
    setGPX(null);
    setGPXStatus(NO_STATUS);
    setTrackStatus(NO_STATUS);
  }, []);

  const saveTrack = useCallback(async (name: string, xml: string, onStatus: (status: Status) => void) => {
    try {
      await createTrackMutation.mutateAsync({ name, gpx: xml });
      onStatus({ text: `Saved “${name}” to the rig.`, error: false });
    } catch (error) {
      onStatus({ text: errorText(error, "The rig track store is unavailable."), error: true });
    }
  }, [createTrackMutation]);

  const deleteTrack = useCallback(async (track: Track) => {
    try {
      await deleteTrackMutation.mutateAsync(track.id);
    } catch (error) {
      setTrackStatus({ text: errorText(error, "Could not delete the track."), error: true });
    }
  }, [deleteTrackMutation]);

  const loadSavedTrack = useCallback((track: Track) => {
    try {
      applyGPX(track.gpx, track.name);
    } catch (error) {
      setTrackStatus({ text: errorText(error, "Could not display the track."), error: true });
    }
  }, [applyGPX]);

  const saveCurrentGPX = useCallback(() => {
    if (!gpx) return;
    void saveTrack(trackSaveName.trim() || "Saved GPX track", gpx.xml, setTrackStatus);
  }, [gpx, saveTrack, trackSaveName]);

  return {
    gpx,
    gpxStatus,
    trackSaveName,
    setTrackSaveName,
    trackStatus,
    applyGPX,
    openGPXFile,
    clearGPX,
    saveTrack,
    saveCurrentGPX,
    deleteTrack,
    loadSavedTrack,
  };
}

export function useWaypointAndRecorderController({
  geo,
  units,
  applyGPX,
  saveTrack,
  onFallbackTrips,
}: {
  geo: ReturnType<typeof useGeolocation>;
  units: Units;
  applyGPX(xml: string, name: string): void;
  saveTrack(name: string, xml: string, onStatus: (status: Status) => void): Promise<void>;
  onFallbackTrips(): void;
}) {
  const createWaypointMutation = useCreateWaypointMutation();
  const deleteWaypointMutation = useDeleteWaypointMutation();
  const [waypointStatus, setWaypointStatus] = useState<Status>(NO_STATUS);
  const [pickedWaypoint, setPickedWaypoint] = useState<LngLat | null>(null);
  const [recordName, setRecordName] = useState("");
  const [recordNote, setRecordNote] = useState<Status | null>(null);

  const createWaypoint = useCallback(async (input: { name: string; coords: string; notes: string }) => {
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
  }, [createWaypointMutation]);

  const saveInspectedWaypoint = useCallback(async (inspected: FeatureInspection): Promise<boolean> => {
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
      onFallbackTrips();
      return false;
    }
  }, [createWaypointMutation, onFallbackTrips]);

  const pinSearchResult = useCallback(async (match: SearchMatch) => {
    try {
      await createWaypointMutation.mutateAsync({
        name: match.name,
        lat: match.latitude,
        lon: match.longitude,
        notes: match.category || "Search pin",
      });
    } catch {
      // Quick pin keeps map context undisturbed; waypoint panel surfaces store status.
    }
  }, [createWaypointMutation]);

  const deleteWaypoint = useCallback(async (waypoint: Waypoint) => {
    try {
      await deleteWaypointMutation.mutateAsync(waypoint.id);
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not delete the waypoint."), error: true });
    }
  }, [deleteWaypointMutation]);

  const recorded = useMemo(() => geo.breadcrumbs.map(point => [point.lon, point.lat] as LngLat), [geo.breadcrumbs]);
  const recordedKm = useMemo(() => pathKm(recorded), [recorded]);

  const recordStatus: Status = recordNote ?? (geo.recording || geo.breadcrumbs.length
    ? {
        text: `${geo.recording ? "Recording" : "Recorded"} · ${geo.breadcrumbs.length} pt${geo.breadcrumbs.length === 1 ? "" : "s"} · ${formatDistance(recordedKm, units)}`,
        error: false,
      }
    : NO_STATUS);

  const toggleRecording = useCallback(() => {
    setRecordNote(null);
    if (!geo.recording && !recordName) setRecordName(`Field track ${new Date().toISOString().slice(0, 10)}`);
    geo.toggleRecording();
  }, [geo, recordName]);

  const saveRecording = useCallback(async (nameOverride?: string) => {
    if (!geo.breadcrumbs.length) return;
    geo.stopRecording();
    const name = (nameOverride ?? recordName).trim() || `Field track ${new Date().toISOString().slice(0, 10)}`;
    setRecordName(name);
    const xml = buildGPX(name, geo.breadcrumbs);
    applyGPX(xml, `${name}.gpx`);
    const points = geo.breadcrumbs.length;
    await saveTrack(name, xml, status =>
      setRecordNote(status.error ? status : { text: `Saved “${name}” · ${points} pts`, error: false }),
    );
  }, [applyGPX, geo, recordName, saveTrack]);

  const discardRecording = useCallback(() => {
    setRecordNote(null);
    geo.discardRecording();
  }, [geo]);

  const recorder: RecorderView = {
    recording: geo.recording,
    points: geo.breadcrumbs.length,
    km: recordedKm,
    name: recordName,
    onName: setRecordName,
    onToggle: toggleRecording,
    onSave: saveRecording,
    onDiscard: discardRecording,
    status: recordStatus,
  };

  return {
    waypointStatus,
    setWaypointStatus,
    pickedWaypoint,
    setPickedWaypoint,
    createWaypoint,
    saveInspectedWaypoint,
    pinSearchResult,
    deleteWaypoint,
    recorded,
    recorder,
  };
}

export function usePackSlicerController({
  basemap,
  viewState,
  gpx,
  route,
  searchPackID,
  setSearchPackID,
  showPreview,
}: {
  basemap: LibraryEntry | null;
  viewState: ViewState | null;
  gpx: LoadedGPX | null;
  route: RouteResponse | null;
  searchPackID: string;
  setSearchPackID(id: string): void;
  showPreview(bounds: Bounds, title: string, fit: boolean): void;
}) {
  const slicePackMutation = useSlicePackMutation();
  const deletePackMutation = useDeletePackMutation();
  const [sliceMode, setSliceMode] = useState<SliceMode>("viewport");
  const [bufferKm, setBufferKm] = useState(5);
  const [drawingBBox, setDrawingBBox] = useState(false);
  const [drawnBounds, setDrawnBounds] = useState<Bounds | null>(null);
  const [sliceBusy, setSliceBusy] = useState(false);
  const [sliceStatus, setSliceStatus] = useState<Status>(NO_STATUS);

  const sliceTarget = useMemo<Bounds | null>(() => {
    if (sliceMode === "bbox") return drawnBounds;
    if (sliceMode === "corridor") {
      if (gpx) return bufferBounds(gpx.bounds, bufferKm);
      if (route) return bufferBounds(route.bounds, bufferKm);
      return null;
    }
    return viewState?.bounds ?? basemap?.bounds ?? null;
  }, [sliceMode, drawnBounds, gpx, route, bufferKm, viewState, basemap]);

  const drawnArea = useMemo(() => (drawnBounds ? boundsMetrics(drawnBounds) : null), [drawnBounds]);

  const slicePack = useCallback(async (name: string) => {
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
  }, [basemap, bufferKm, gpx, showPreview, sliceMode, slicePackMutation, sliceTarget]);

  const deletePack = useCallback(async (pack: Pack, token: string) => {
    const res = await deletePackMutation.mutateAsync({ id: pack.id, token });
    if (searchPackID === pack.id) setSearchPackID("");
    return res;
  }, [deletePackMutation, searchPackID, setSearchPackID]);

  const targetHint = sliceMode === "bbox"
    ? "Drag a rectangle on the map to select trip pack bounds."
    : sliceMode === "corridor"
      ? "Open a GPX track or plan a route to slice a buffered corridor."
      : "Open a regional basemap to choose an area.";

  return {
    sliceMode,
    setSliceMode,
    bufferKm,
    setBufferKm,
    drawingBBox,
    setDrawingBBox,
    drawnBounds,
    setDrawnBounds,
    sliceBusy,
    sliceStatus,
    setSliceStatus,
    sliceTarget,
    drawnArea,
    targetHint,
    slicePack,
    deletePack,
  };
}

export function useMapFieldSync({
  engineRef,
  demsRef,
  terrain3dRef,
  theme,
  units,
  dems,
  terrain3d,
  activeDraw,
  gpx,
  geoPosition,
  searchPin,
  inspection,
  route,
  routeStart,
  routeEnd,
  recorded,
  waypoints,
  preview,
  drawnBounds,
}: {
  engineRef: RefObject<MapEngine | null>;
  demsRef: RefObject<LibraryEntry[]>;
  terrain3dRef: RefObject<boolean>;
  theme: Theme;
  units: Units;
  dems: LibraryEntry[];
  terrain3d: boolean;
  activeDraw: boolean;
  gpx: LoadedGPX | null;
  geoPosition: LngLat | null;
  searchPin: SearchMatch | null;
  inspection: FeatureInspection | null;
  route: RouteResponse | null;
  routeStart: string;
  routeEnd: string;
  recorded: LngLat[];
  waypoints: Waypoint[] | null;
  preview: { bounds: Bounds; title: string } | null;
  drawnBounds: Bounds | null;
}) {
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    engineRef.current?.setTheme(theme);
  }, [engineRef, theme]);

  useLayoutEffect(() => {
    document.documentElement.dataset.units = units;
    engineRef.current?.setUnits(units);
  }, [engineRef, units]);

  useLayoutEffect(() => {
    demsRef.current = dems;
    engineRef.current?.syncDemSources(dems);
  }, [dems, demsRef, engineRef]);

  useLayoutEffect(() => {
    document.documentElement.dataset.terrain3d = String(terrain3d);
    terrain3dRef.current = terrain3d;
    engineRef.current?.setTerrain3D(terrain3d);
  }, [engineRef, terrain3d, terrain3dRef]);

  useLayoutEffect(() => {
    engineRef.current?.setDrawMode(activeDraw);
  }, [activeDraw, engineRef]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-gpx", gpx?.data ?? featureCollection());
  }, [engineRef, gpx]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-location", geoPosition ? featureCollection([feature("Point", geoPosition)]) : featureCollection());
  }, [engineRef, geoPosition]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-search",
      searchPin ? featureCollection([feature("Point", [searchPin.longitude, searchPin.latitude], { name: searchPin.name })]) : featureCollection(),
    );
  }, [engineRef, searchPin]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-inspect",
      inspection ? featureCollection([feature("Point", inspection.lngLat, { title: inspection.title })]) : featureCollection(),
    );
  }, [engineRef, inspection]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-route",
      route ? featureCollection([feature("LineString", route.geometry.coordinates)]) : featureCollection(),
    );
  }, [engineRef, route]);

  const routeStops = useMemo(() => {
    const stops = [];
    for (const [stop, text] of [["start", routeStart], ["end", routeEnd]] as const) {
      try {
        stops.push(feature("Point", parseLngLat(text, stop), { stop }));
      } catch {
        // Incomplete coordinates are omitted until valid.
      }
    }
    return featureCollection(stops);
  }, [routeStart, routeEnd]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-route-stops", routeStops);
  }, [engineRef, routeStops]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-recorded",
      featureCollection([
        ...(recorded.length >= 2 ? [feature("LineString", recorded)] : []),
        ...recorded.map(point => feature("Point", point)),
      ]),
    );
  }, [engineRef, recorded]);

  useLayoutEffect(() => {
    const wpFeatures = (waypoints ?? []).map(wp =>
      feature("Point", [wp.lon, wp.lat], {
        id: wp.id,
        name: wp.name,
        notes: wp.notes,
        coords: `${wp.lat.toFixed(4)}, ${wp.lon.toFixed(4)}`,
      }),
    );
    engineRef.current?.setField("field-waypoints", featureCollection(wpFeatures));
  }, [engineRef, waypoints]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-preview", preview ? featureCollection([bboxPolygon(preview.bounds, preview.title)]) : featureCollection());
  }, [engineRef, preview]);

  useLayoutEffect(() => {
    if (!drawnBounds) {
      engineRef.current?.setField("field-bbox", featureCollection());
      return;
    }
    const [w, s, e, n] = drawnBounds;
    engineRef.current?.setField(
      "field-bbox",
      featureCollection([
        bboxPolygon(drawnBounds, "Drawn pack box"),
        feature("Point", [w, s]),
        feature("Point", [e, s]),
        feature("Point", [e, n]),
        feature("Point", [w, n]),
      ]),
    );
  }, [drawnBounds, engineRef]);
}
