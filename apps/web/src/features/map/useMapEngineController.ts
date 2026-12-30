import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { View } from "@/components/chrome/Rail";
import type { QRTarget } from "@/features/rig/QrModal";
import type { PickMode } from "./Cockpit";
import { isConnectionFailure, MapEngine, type EngineEvents, type LayerControl, type ViewState } from "./engine";
import { defaultLayerControl, useClassifiedLibrary } from "./useApplianceData";
import { errorText, NO_STATUS, type Status } from "./useFieldControllers";
import { ApplianceUnreachableError, type Advisory, type Bounds, type LibraryEntry, type LngLat, type Pack } from "@/lib/api";
import { searchPackIdAtom } from "@/lib/atoms";
import type { Glyphs, Theme } from "@/lib/cartography";
import type { QuickRegion, Units } from "@/lib/geo";
import type { FeatureInspection } from "@/lib/inspector";
import { probeGlyphs, queryKeys } from "@/lib/queries";
import { createValueStore } from "@/lib/store";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

const TILE_RECOVERY_INTERVAL_MS = 10_000;

const SHORTCUT_VIEWS: Record<string, View> = {
  "1": "map",
  "2": "trips",
  "3": "library",
  "4": "reference",
};

export function useMapEngineLifecycle({
  mapContainer,
  engineRef,
  demsRef,
  terrain3dRef,
  entries,
  hasLibrary,
  libraryUpdatedAt,
  packs,
  advisories,
  theme,
  units,
  measureActive,
  onMeasurePoint,
  pickMode,
  setPickMode,
  onPickRouteCoord,
  onPickWaypointCoord,
  onDrawBBox,
  onCloseSheetsForInspect,
  warmLazyViews,
}: {
  mapContainer: RefObject<HTMLDivElement | null>;
  engineRef: RefObject<MapEngine | null>;
  demsRef: RefObject<LibraryEntry[]>;
  terrain3dRef: RefObject<boolean>;
  entries: LibraryEntry[] | undefined;
  hasLibrary: boolean;
  libraryUpdatedAt: number;
  packs: Pack[] | null;
  advisories: Advisory[] | null;
  theme: Theme;
  units: Units;
  measureActive: boolean;
  onMeasurePoint(lngLat: LngLat): void;
  pickMode: PickMode;
  setPickMode(mode: PickMode): void;
  onPickRouteCoord(stop: "start" | "end" | `via:${string}`, text: string): void;
  onPickWaypointCoord(lngLat: LngLat): void;
  onDrawBBox(bounds: Bounds, complete: boolean): void;
  onCloseSheetsForInspect(): void;
  warmLazyViews(): void;
}) {
  const [, setSearchPackID] = useAtom(searchPackIdAtom);
  const [glyphs, setGlyphs] = useState<Glyphs | null | undefined>(undefined);
  const [basemapID, setBasemapID] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, LayerControl>>({});
  const [mapReady, setMapReady] = useState(false);
  const [mapMessage, setMapMessage] = useState("");
  const [viewState, setViewState] = useState<ViewState | null>(null);
  const [cursorStore] = useState(() => createValueStore<LngLat | null>(null));
  const [tilesLostAt, setTilesLostAt] = useState(0);
  const lastRecovery = useRef(0);
  const queryClient = useQueryClient();
  const [inspection, setInspection] = useState<FeatureInspection | null>(null);

  const lib = useClassifiedLibrary({
    entries,
    hasLibrary,
    overrides,
    basemapID,
    packs,
    viewState,
    mapReady,
    advisories,
  });

  const reportMapError = useCallback((message: string) => {
    if (!isConnectionFailure(message)) {
      setMapMessage(message);
      return;
    }
    setMapMessage(new ApplianceUnreachableError().message);
    setTilesLostAt(lostAt => lostAt || Date.now());
  }, []);

  const handlers = useRef<EngineEvents | null>(null);
  useLayoutEffect(() => {
    handlers.current = {
      ready: () => {
        setMapReady(true);
        setMapMessage("");
      },
      error: reportMapError,
      view: setViewState,
      cursor: lngLat => cursorStore.set(lngLat),
      click: (lngLat, inspected) => {
        if (measureActive) {
          onMeasurePoint(lngLat);
          return;
        }
        if (pickMode === "start" || pickMode === "end" || pickMode.startsWith("via:")) {
          onPickRouteCoord(pickMode as "start" | "end" | `via:${string}`, `${lngLat[0]}, ${lngLat[1]}`);
          setPickMode("");
          return;
        }
        if (pickMode === "waypoint") {
          onPickWaypointCoord(lngLat);
          setPickMode("");
          return;
        }
        if (inspected) onCloseSheetsForInspect();
        setInspection(inspected);
      },
      drawBBox: onDrawBBox,
    };
  }, [
    reportMapError,
    cursorStore,
    onDrawBBox,
    measureActive,
    pickMode,
    onCloseSheetsForInspect,
    onMeasurePoint,
    onPickRouteCoord,
    setPickMode,
    onPickWaypointCoord,
  ]);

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
    const warmTimer = setTimeout(warmLazyViews, 120);
    return () => {
      clearTimeout(warmTimer);
      engine.destroy();
    };
  }, [engineRef, mapContainer, warmLazyViews]);

  // Probing before the appliance answers would settle on "no fonts" and leave
  // the map without labels for the rest of the session.
  useEffect(() => {
    if (!hasLibrary) return;
    let current = true;
    void probeGlyphs().then(found => {
      if (current) setGlyphs(found);
    });
    return () => {
      current = false;
    };
  }, [hasLibrary]);

  const layerIDs = [...lib.rasters, ...lib.overlays].map(entry => entry.id).sort().join();
  const mountedLayerIDs = useRef<string | null>(null);

  const mountBasemap = useCallback(async (entry: LibraryEntry, keepView = false) => {
    const engine = engineRef.current;
    if (!engine) return;
    mountedLayerIDs.current = layerIDs;
    setBasemapID(entry.id);
    setMapReady(false);
    setInspection(null);
    setMapMessage("Reading map archive…");
    try {
      await engine.mount({
        basemap: entry,
        basemapControl: lib.controls[entry.id] ?? defaultLayerControl(entry, false),
        rasters: lib.rasters.map(raster => ({ entry: raster, control: lib.controls[raster.id]! })),
        dems: demsRef.current,
        overlays: lib.overlays.map(overlay => ({ entry: overlay, control: lib.controls[overlay.id]! })),
        theme,
        glyphs: glyphs ?? null,
        units,
        terrain3d: terrain3dRef.current,
        keepView,
      });
    } catch (error) {
      reportMapError(errorText(error, "Could not open the map archive."));
    }
  }, [demsRef, engineRef, glyphs, layerIDs, lib.controls, lib.overlays, lib.rasters, reportMapError, terrain3dRef, theme, units]);

  // Once tiles stop loading, ask for the library until the appliance answers
  // (its query retries by itself), then reload what failed in the meantime.
  useEffect(() => {
    if (tilesLostAt) void queryClient.refetchQueries({ queryKey: queryKeys.library }, { cancelRefetch: false });
  }, [queryClient, tilesLostAt]);

  const recoverMap = useEffectEvent(() => {
    lastRecovery.current = Date.now();
    setTilesLostAt(0);
    setMapMessage("");
    const engine = engineRef.current;
    if (engine?.mounted) engine.reloadTiles();
    else if (lib.basemap) void mountBasemap(lib.basemap);
  });

  useEffect(() => {
    if (!tilesLostAt || libraryUpdatedAt <= tilesLostAt) return;
    const wait = Math.max(0, lastRecovery.current + TILE_RECOVERY_INTERVAL_MS - Date.now());
    const timer = setTimeout(() => recoverMap(), wait);
    return () => clearTimeout(timer);
  }, [libraryUpdatedAt, tilesLostAt]);

  const autoMounted = useRef(false);
  const syncedBasemapPack = useRef<string | null>(null);

  useEffect(() => {
    if (autoMounted.current || glyphs === undefined || !hasLibrary) return;
    const first = lib.basemaps[0];
    if (!first) return;
    autoMounted.current = true;
    void mountBasemap(first);
  }, [glyphs, hasLibrary, lib.basemaps, mountBasemap]);

  useEffect(() => {
    if (!hasLibrary || !basemapID) return;
    if (!lib.basemaps.some(entry => entry.id === basemapID)) {
      const next = lib.basemaps[0];
      if (next) void mountBasemap(next);
      else setBasemapID(null);
    }
  }, [basemapID, hasLibrary, lib.basemaps, mountBasemap]);

  // Layers join the map only when it is mounted, so one installed or deleted
  // while the map is open needs a new mount.
  useEffect(() => {
    if (!lib.basemap || mountedLayerIDs.current === null || mountedLayerIDs.current === layerIDs) return;
    void mountBasemap(lib.basemap, true);
  }, [layerIDs, lib.basemap, mountBasemap]);

  useEffect(() => {
    if (!basemapID || packs === null || syncedBasemapPack.current === basemapID) return;
    syncedBasemapPack.current = basemapID;
    const region = lib.quickRegions.find(item => item.id === basemapID);
    if (region) setSearchPackID(region.packId);
  }, [basemapID, lib.quickRegions, packs, setSearchPackID]);

  const handleRegionJump = useCallback((region: QuickRegion) => {
    syncedBasemapPack.current = region.basemap.id;
    setSearchPackID(region.packId);
    setInspection(null);
    if (region.basemap.id !== basemapID) void mountBasemap(region.basemap);
    else engineRef.current?.flyToBounds(region.bounds, 13.5, 36);
  }, [basemapID, engineRef, mountBasemap, setSearchPackID]);

  const setControl = useCallback((entry: LibraryEntry, control: LayerControl) => {
    setOverrides(current => ({ ...current, [entry.id]: control }));
    const engine = engineRef.current;
    if (!engine) return;
    if (lib.overlays.includes(entry)) engine.setOverlay(entry, control);
    else if (lib.rasters.includes(entry)) engine.setRaster(entry, control);
    else if (entry.id === basemapID) {
      engine.setBasemapVisible(control.visible);
      engine.setBasemapOpacity(control.opacity);
    }
  }, [basemapID, engineRef, lib.overlays, lib.rasters]);

  return {
    lib,
    basemapID,
    viewState,
    mapMessage,
    cursorStore,
    inspection,
    setInspection,
    mountBasemap,
    handleRegionJump,
    setControl,
  };
}

export function useExplorerShortcuts({
  view,
  selectView,
  qrTarget,
  setQRTarget,
  layersOpen,
  setLayersOpen,
  legendOpen,
  setLegendOpen,
  drawingBBox,
  setDrawingBBox,
  measureActive,
  onStopMeasure,
  pickMode,
  setPickMode,
  inspection,
  setInspection,
  routeOpen,
  setRouteOpen,
  searchInputRef,
  onCycleTheme,
  onTogglePalette,
}: {
  view: View;
  selectView(next: View): void;
  qrTarget: QRTarget | null;
  setQRTarget(next: QRTarget | null): void;
  layersOpen: boolean;
  setLayersOpen(update: boolean | ((prev: boolean) => boolean)): void;
  legendOpen: boolean;
  setLegendOpen(next: boolean): void;
  drawingBBox: boolean;
  setDrawingBBox(next: boolean): void;
  measureActive: boolean;
  onStopMeasure(): void;
  pickMode: PickMode;
  setPickMode(next: PickMode): void;
  inspection: FeatureInspection | null;
  setInspection(next: FeatureInspection | null): void;
  routeOpen: boolean;
  setRouteOpen(next: boolean): void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onCycleTheme(): void;
  onTogglePalette(): void;
}) {
  const dismissActiveOverlay = () => {
    if (qrTarget) return setQRTarget(null);
    if (view === "library" || view === "reference") return selectView("map");
    if (layersOpen) return setLayersOpen(false);
    if (legendOpen) return setLegendOpen(false);
    if (measureActive) return onStopMeasure();
    if (drawingBBox) return setDrawingBBox(false);
    if (pickMode) return setPickMode("");
    if (inspection) return setInspection(null);
    if (routeOpen && view === "map") return setRouteOpen(false);
    if (view !== "map") selectView("map");
  };

  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
      if (qrTarget) return;
      event.preventDefault();
      onTogglePalette();
      return;
    }
    if (event.key === "Escape") {
      if (isEditableTarget(event.target)) (event.target as HTMLElement).blur();
      else dismissActiveOverlay();
      return;
    }
    if (isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;

    // A modal dialog owns the keyboard; its backdrop hides what these would change.
    if (qrTarget) return;

    const targetView = SHORTCUT_VIEWS[event.key];
    if (targetView) {
      event.preventDefault();
      selectView(targetView);
      return;
    }
    const lower = event.key.toLowerCase();
    if (event.key === "/") {
      event.preventDefault();
      selectView("map");
      requestAnimationFrame(() => searchInputRef.current?.focus());
    } else if (lower === "l") {
      event.preventDefault();
      if (view !== "map" && view !== "trips") selectView("map");
      setLayersOpen(open => {
        if (!open) setInspection(null);
        return !open;
      });
    } else if (lower === "d") {
      event.preventDefault();
      onCycleTheme();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, []);
}

export { NO_STATUS, type Status };
