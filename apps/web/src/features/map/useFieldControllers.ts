import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { SliceMode } from "@/features/trips/TripsPanel";
import type { MapEngine, ViewState } from "./engine";
import type { RecorderView } from "./FieldHud";
import { MAX_ROUTE_STOPS, type RouteStopDraft } from "./RouteBuilderParts";
import { requestRouteComparison } from "./routeCompare";
import { DEFAULT_WAYPOINT_FILTER, waypointFilterActive, type WaypointCategoryFilter } from "@/features/trips/waypointFilter";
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
  type WaypointCategory,
  type WaypointPatch,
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
  unwrapPath,
  type Units,
} from "@/lib/geo";
import { buildGPX, buildRouteGPX, decodeGPX, parseGPX, type ParsedGPX } from "@/lib/gpx";
import type { FeatureInspection } from "@/lib/inspector";
import {
  queryKeys,
  useCreateTrackMutation,
  useCreateWaypointMutation,
  useDeletePackMutation,
  useDeleteTrackMutation,
  useDeleteWaypointMutation,
  useSlicePackMutation,
  useUpdateWaypointMutation,
} from "@/lib/queries";
import { createSingleFlight } from "@/lib/singleFlight";
import { createValueStore, type ValueStore } from "@/lib/store";
import { normalizeWaypointCategory } from "@/lib/waypointMeta";
import type { DeleteOutcome } from "@/components/ui/ConfirmDelete";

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

const INITIAL_STOPS: RouteStopDraft[] = [
  { id: "stop-start", text: "" },
  { id: "stop-end", text: "" },
];

function parseStopWaypoints(texts: string[]): { longitude: number; latitude: number; name: string }[] {
  const waypoints: { longitude: number; latitude: number; name: string }[] = [];
  for (let i = 0; i < texts.length; i++) {
    const label = i === 0 ? "Start" : i === texts.length - 1 ? "Destination" : `Stop ${i}`;
    const [lon, lat] = parseLngLat(texts[i] ?? "", label);
    waypoints.push({ longitude: lon, latitude: lat, name: label });
  }
  return waypoints;
}

export function useMeasureController() {
  const [active, setActive] = useState(false);
  const [points, setPoints] = useState<LngLat[]>([]);

  const toggle = useCallback(() => {
    if (active) {
      setActive(false);
      setPoints([]);
    } else {
      setActive(true);
    }
  }, [active]);

  const stop = useCallback(() => {
    setActive(false);
    setPoints([]);
  }, []);

  const clear = useCallback(() => setPoints([]), []);
  const addPoint = useCallback((pt: LngLat) => setPoints(prev => [...prev, pt]), []);

  return { active, points, toggle, stop, clear, addPoint };
}

export function useRouteController(
  engineRef: RefObject<MapEngine | null>,
  routing: Capability | undefined,
  onFocusMapForRoute: () => void,
) {
  const [routeOpen, setRouteOpen] = useState(false);
  const [costing, setCosting] = useState<Costing>("auto");
  const [stops, setStops] = useState<RouteStopDraft[]>(INITIAL_STOPS);
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const [scrubPointStore] = useState(() => createValueStore<LngLat | null>(null));
  const [routeStatus, setRouteStatus] = useState<Status | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareRoutes, setCompareRoutes] = useState<RouteResponse[]>([]);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareStatus, setCompareStatus] = useState<Status>(NO_STATUS);
  const [compareOverlayCosting, setCompareOverlayCosting] = useState<Costing | null>(null);
  const routeVersion = useRef(0);
  const compareVersion = useRef(0);
  const viaSeq = useRef(0);

  const clearComparison = useCallback(() => {
    compareVersion.current++;
    setCompareRoutes(prev => (prev.length ? [] : prev));
    setCompareBusy(prev => (prev ? false : prev));
    setCompareStatus(prev => (prev.text || prev.error ? NO_STATUS : prev));
    setCompareOverlayCosting(prev => (prev ? null : prev));
    setCompareOpen(prev => (prev ? false : prev));
  }, []);

  const changeCosting = useCallback((next: Costing) => {
    setCosting(next);
    clearComparison();
  }, [clearComparison]);

  const changeStop = useCallback((id: string, text: string) => {
    setStops(prev => prev.map(item => (item.id === id ? { ...item, text } : item)));
    clearComparison();
  }, [clearComparison]);

  const addStop = useCallback(() => {
    const nextId = `stop-via-${++viaSeq.current}`;
    setStops(prev => {
      if (prev.length >= MAX_ROUTE_STOPS) return prev;
      const via: RouteStopDraft = { id: nextId, text: "" };
      return [...prev.slice(0, -1), via, prev[prev.length - 1]!];
    });
    clearComparison();
  }, [clearComparison]);

  const removeStop = useCallback((id: string) => {
    setStops(prev => (prev.length <= 2 ? prev : prev.filter((item, idx) => idx === 0 || idx === prev.length - 1 || item.id !== id)));
    clearComparison();
  }, [clearComparison]);

  const moveStop = useCallback((id: string, direction: -1 | 1) => {
    setStops(prev => {
      const idx = prev.findIndex(item => item.id === id);
      const target = idx + direction;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const tmp = copy[idx]!;
      copy[idx] = copy[target]!;
      copy[target] = tmp;
      return copy;
    });
    clearComparison();
  }, [clearComparison]);

  const setPickedCoord = useCallback((target: "start" | "end" | `via:${string}`, text: string) => {
    setStops(prev => {
      if (target === "start") return [{ ...prev[0]!, text }, ...prev.slice(1)];
      if (target === "end") return [...prev.slice(0, -1), { ...prev[prev.length - 1]!, text }];
      const viaId = target.slice(4);
      return prev.map(item => (item.id === viaId ? { ...item, text } : item));
    });
    setRouteStatus(NO_STATUS);
    clearComparison();
  }, [clearComparison]);

  const submitRoute = useCallback(async (stopTexts?: string[]) => {
    const texts = stopTexts ?? stops.map(item => item.text);
    let waypoints: { longitude: number; latitude: number; name: string }[];
    try {
      waypoints = parseStopWaypoints(texts);
    } catch (error) {
      setRouteStatus({ text: errorText(error, "Check the route coordinates."), error: true });
      return;
    }
    const version = ++routeVersion.current;
    clearComparison();
    setRouteBusy(true);
    scrubPointStore.set(null);
    setRouteStatus({ text: "Calculating local route…", error: false });
    try {
      const body = await api.route({ costing, waypoints });
      if (version !== routeVersion.current) return;
      setRoute(body);
      setRouteStatus(NO_STATUS);
      engineRef.current?.fitBounds(body.bounds, 14, 56);
    } catch (error) {
      if (version !== routeVersion.current) return;
      const suffix = route ? " The previous route is still displayed." : "";
      setRouteStatus({ text: errorText(error, "Local routing is unavailable.") + suffix, error: true });
    } finally {
      if (version === routeVersion.current) setRouteBusy(false);
    }
  }, [clearComparison, costing, engineRef, route, scrubPointStore, stops]);

  const toggleCompare = useCallback(async () => {
    if (compareOpen) {
      compareVersion.current++;
      setCompareOpen(false);
      setCompareOverlayCosting(null);
      setCompareBusy(false);
      setCompareStatus(NO_STATUS);
      return;
    }
    if (!route) return;
    let waypoints: { longitude: number; latitude: number; name: string }[];
    try {
      waypoints = parseStopWaypoints(stops.map(item => item.text));
    } catch (error) {
      setCompareOpen(true);
      setCompareRoutes([route]);
      setCompareStatus({ text: errorText(error, "Check the route coordinates."), error: true });
      return;
    }
    const version = ++compareVersion.current;
    setCompareOpen(true);
    setCompareRoutes([route]);
    setCompareOverlayCosting(null);
    setCompareBusy(true);
    setCompareStatus({ text: "Comparing routing profiles…", error: false });
    const outcome = await requestRouteComparison({
      activeRoute: route,
      waypoints,
      request: body => api.route(body),
    });
    if (version !== compareVersion.current) return;
    setCompareRoutes(outcome.routes);
    setCompareBusy(false);
    if (outcome.failures.length > 0) {
      const names = outcome.failures.map(item => item.label).join(", ");
      setCompareStatus({ text: `${names} unavailable for these stops.`, error: true });
    } else {
      setCompareStatus(NO_STATUS);
    }
  }, [compareOpen, route, stops]);

  const toggleCompareOverlay = useCallback((next: Costing) => {
    setCompareOverlayCosting(prev => (prev === next ? null : next));
  }, []);

  const useComparedRoute = useCallback((candidate: RouteResponse) => {
    routeVersion.current++;
    compareVersion.current++;
    setCosting(candidate.costing);
    setRoute(candidate);
    scrubPointStore.set(null);
    setRouteBusy(false);
    setRouteStatus(NO_STATUS);
    setCompareOpen(false);
    setCompareRoutes([]);
    setCompareBusy(false);
    setCompareStatus(NO_STATUS);
    setCompareOverlayCosting(null);
    engineRef.current?.fitBounds(candidate.bounds, 14, 56);
  }, [engineRef, scrubPointStore]);

  const compareOverlayRoute = useMemo(
    () => compareRoutes.find(item => item.costing === compareOverlayCosting) ?? null,
    [compareOverlayCosting, compareRoutes],
  );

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
    setPickedCoord(stop, text);
    setRouteOpen(true);
    onFocusMapForRoute();
  }, [onFocusMapForRoute, setPickedCoord]);

  const swapStops = useCallback(() => {
    setStops(prev => [...prev].reverse());
    clearComparison();
  }, [clearComparison]);

  const clearRoute = useCallback(() => {
    routeVersion.current++;
    clearComparison();
    setRoute(null);
    scrubPointStore.set(null);
    setRouteBusy(false);
    setRouteStatus(NO_STATUS);
  }, [clearComparison, scrubPointStore]);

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
    setCosting: changeCosting,
    stops,
    changeStop,
    addStop,
    removeStop,
    moveStop,
    setPickedCoord,
    route,
    scrubPointStore,
    setScrubPoint: scrubPointStore.set,
    routeBusy,
    setRouteStatus,
    effectiveStatus: routeStatus ?? routeIdle,
    disclaimer: route?.disclaimer || routing?.disclaimer || DEFAULT_DISCLAIMER,
    submitRoute,
    exportRouteGPX,
    setRouteStop,
    swapStops,
    clearRoute,
    compareOpen,
    compareRoutes,
    compareBusy,
    compareStatus,
    compareOverlayCosting,
    compareOverlayRoute,
    toggleCompare,
    toggleCompareOverlay,
    useComparedRoute,
  };
}

export function useGpxTrackController(engineRef: RefObject<MapEngine | null>) {
  const queryClient = useQueryClient();
  const createTrackMutation = useCreateTrackMutation();
  const deleteTrackMutation = useDeleteTrackMutation();
  const [gpx, setGPX] = useState<LoadedGPX | null>(null);
  const [gpxStatus, setGPXStatus] = useState<Status>(NO_STATUS);
  const [trackSaveName, setTrackSaveName] = useState("");
  const [trackStatus, setTrackStatus] = useState<Status>(NO_STATUS);
  const gpxVersion = useRef(0);
  const [once] = useState(createSingleFlight);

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
      const xml = decodeGPX(new Uint8Array(await file.arrayBuffer()));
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
      await once(`save:${name}:${xml}`, async () => {
        // The list is refreshed after every save, including one that timed out
        // but reached the rig, so saving again finds the track already there.
        const tracks = queryClient.getQueryData<Track[] | null>(queryKeys.tracks);
        if (tracks?.some(track => track.name === name && track.gpx === xml)) return;
        await createTrackMutation.mutateAsync({ name, gpx: xml });
      });
      onStatus({ text: `Saved “${name}” to the rig.`, error: false });
    } catch (error) {
      onStatus({ text: errorText(error, "The rig track store is unavailable."), error: true });
    }
  }, [createTrackMutation, once, queryClient]);

  const deleteTrack = useCallback(async (track: Track): Promise<DeleteOutcome> => {
    setTrackStatus({ text: "", error: false });
    try {
      await once(`delete:${track.id}`, () => deleteTrackMutation.mutateAsync(track.id));
      return "deleted";
    } catch (error) {
      setTrackStatus({ text: errorText(error, "Could not delete the track."), error: true });
      return "failed";
    }
  }, [deleteTrackMutation, once]);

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
  const updateWaypointMutation = useUpdateWaypointMutation();
  const deleteWaypointMutation = useDeleteWaypointMutation();
  const [waypointStatus, setWaypointStatus] = useState<Status>(NO_STATUS);
  const [pickedWaypoint, setPickedWaypoint] = useState<LngLat | null>(null);
  const [waypointFilterQuery, setWaypointFilterQuery] = useState("");
  const [waypointFilterCategory, setWaypointFilterCategory] = useState<WaypointCategoryFilter>(DEFAULT_WAYPOINT_FILTER);
  const clearWaypointFilter = useCallback(() => {
    setWaypointFilterQuery("");
    setWaypointFilterCategory(DEFAULT_WAYPOINT_FILTER);
  }, []);
  const [recordName, setRecordName] = useState("");
  const [recordNote, setRecordNote] = useState<Status | null>(null);
  const [once] = useState(createSingleFlight);

  const createWaypoint = useCallback(async (input: { name: string; coords: string; notes: string; category?: WaypointCategory | "" }) => {
    if (!input.name) {
      setWaypointStatus({ text: "Enter a waypoint name.", error: true });
      return false;
    }
    try {
      const [lon, lat] = parseLngLat(input.coords, "Waypoint");
      await once(`create:${input.name}:${lon},${lat}`, () => createWaypointMutation.mutateAsync({
        name: input.name,
        lat,
        lon,
        notes: input.notes,
        ...(input.category ? { category: input.category } : {}),
      }));
      setWaypointStatus({ text: `Saved “${input.name}” to the rig.`, error: false });
      setPickedWaypoint(null);
      return true;
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not save the waypoint."), error: true });
      return false;
    }
  }, [createWaypointMutation, once]);

  const updateWaypoint = useCallback(async (waypoint: Waypoint, patch: WaypointPatch) => {
    try {
      await updateWaypointMutation.mutateAsync({ id: waypoint.id, body: patch });
      setWaypointStatus({ text: `Updated “${waypoint.name}”.`, error: false });
      return true;
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not update the waypoint."), error: true });
      return false;
    }
  }, [updateWaypointMutation]);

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
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not save the waypoint."), error: true });
      setPickedWaypoint(inspected.lngLat);
      onFallbackTrips();
      return false;
    }
  }, [createWaypointMutation, onFallbackTrips]);

  const pinSearchResult = useCallback(async (match: SearchMatch): Promise<Status> => {
    try {
      const cat = normalizeWaypointCategory(match.category);
      await once(`create:${match.name}:${match.longitude},${match.latitude}`, () => createWaypointMutation.mutateAsync({
        name: match.name,
        lat: match.latitude,
        lon: match.longitude,
        notes: match.category || "Search pin",
        ...(cat ? { category: cat } : {}),
      }));
      return { text: `Saved “${match.name}” to the rig.`, error: false };
    } catch (error) {
      return { text: errorText(error, "Could not save the waypoint."), error: true };
    }
  }, [createWaypointMutation, once]);

  const deleteWaypoint = useCallback(async (waypoint: Waypoint): Promise<DeleteOutcome> => {
    setWaypointStatus({ text: "", error: false });
    try {
      await once(`delete:${waypoint.id}`, () => deleteWaypointMutation.mutateAsync(waypoint.id));
      return "deleted";
    } catch (error) {
      setWaypointStatus({ text: errorText(error, "Could not delete the waypoint."), error: true });
      return "failed";
    }
  }, [deleteWaypointMutation, once]);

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
    waypointFilterQuery,
    setWaypointFilterQuery,
    waypointFilterCategory,
    setWaypointFilterCategory,
    waypointFilterActive: waypointFilterActive(waypointFilterQuery, waypointFilterCategory),
    clearWaypointFilter,
    pickedWaypoint,
    setPickedWaypoint,
    createWaypoint,
    updateWaypoint,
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

export function routeLineData(route: RouteResponse | null) {
  return route
    ? featureCollection([feature("LineString", unwrapPath(route.geometry.coordinates))])
    : featureCollection();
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
  compareRoute,
  routeStops,
  scrubPointStore,
  measurePoints,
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
  compareRoute: RouteResponse | null;
  routeStops: RouteStopDraft[];
  scrubPointStore: ValueStore<LngLat | null>;
  measurePoints: LngLat[];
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
    engineRef.current?.setField("field-route", routeLineData(route));
  }, [engineRef, route]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-route-compare", routeLineData(compareRoute));
  }, [compareRoute, engineRef]);

  const parsedRouteStops = useMemo(() => {
    const out = [];
    for (let i = 0; i < routeStops.length; i++) {
      const stopRole = i === 0 ? "start" : i === routeStops.length - 1 ? "end" : "via";
      try {
        out.push(feature("Point", parseLngLat(routeStops[i]!.text, stopRole), { stop: stopRole }));
      } catch {
        // Incomplete coordinates are omitted until valid.
      }
    }
    return featureCollection(out);
  }, [routeStops]);

  useLayoutEffect(() => {
    engineRef.current?.setField("field-route-stops", parsedRouteStops);
  }, [engineRef, parsedRouteStops]);

  useLayoutEffect(() => {
    const apply = (point: LngLat | null) => {
      engineRef.current?.setField(
        "field-route-scrub",
        point ? featureCollection([feature("Point", point)]) : featureCollection(),
      );
    };
    apply(scrubPointStore.get());
    return scrubPointStore.subscribe(() => apply(scrubPointStore.get()));
  }, [engineRef, scrubPointStore]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-measure",
      featureCollection([
        ...(measurePoints.length >= 2 ? [feature("LineString", unwrapPath(measurePoints))] : []),
        ...measurePoints.map(point => feature("Point", point)),
      ]),
    );
  }, [engineRef, measurePoints]);

  useLayoutEffect(() => {
    engineRef.current?.setField(
      "field-recorded",
      featureCollection([
        ...(recorded.length >= 2 ? [feature("LineString", unwrapPath(recorded))] : []),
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
        category: normalizeWaypointCategory(wp.category),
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
