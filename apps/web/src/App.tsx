import { useAtom } from "jotai";
import { lazy, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandPalette } from "@/components/chrome/CommandPalette";
import { buildPaletteEntries } from "@/components/chrome/commandPaletteEntries";
import { Rail, type View } from "@/components/chrome/Rail";
import { LiquidGlassDefs } from "@/components/liquid";
import { cx } from "@/components/ui/primitives";
import type { PickMode } from "@/features/map/Cockpit";
import type { MapEngine } from "@/features/map/engine";
import { ConnectedTripsWorkspace, MapChromeStage, SecondaryFullScreenView } from "@/features/map/MapFloatingChrome";
import { filterWaypoints, waypointFilterSummary } from "@/features/trips/waypointFilter";
import { computeRigHealth, useApplianceData } from "@/features/map/useApplianceData";
import {
  NO_STATUS,
  useGpxTrackController,
  useMapFieldSync,
  useMeasureController,
  usePackSlicerController,
  useRouteController,
  useWaypointAndRecorderController,
  type LoadedGPX,
} from "@/features/map/useFieldControllers";
import { useGeolocation } from "@/features/map/useGeolocation";
import { useExplorerShortcuts, useMapEngineLifecycle } from "@/features/map/useMapEngineController";
import { QrModal } from "@/features/rig/QrModal";
import type { Bounds, LibraryEntry, LngLat, SearchMatch } from "./lib/api";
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
import { contains } from "./lib/geo";

const EMPTY_PALETTE_ENTRIES: ReturnType<typeof buildPaletteEntries> = [];
const loadLibraryView = () => import("./features/library/LibraryView");
const loadReferenceView = () => import("./features/rig/ReferenceView");
// React.lazy remembers a failed download, so trying again needs new components.
const createLazyViews = (attempt: number) => ({
  attempt,
  LibraryView: lazy(() => loadLibraryView().then(mod => ({ default: mod.LibraryView }))),
  ReferenceView: lazy(() => loadReferenceView().then(mod => ({ default: mod.ReferenceView }))),
});

// Only a head start: opening the view reports a download that keeps failing.
const warmLazyViews = () => {
  loadLibraryView().catch(() => {});
  loadReferenceView().catch(() => {});
};

function computeCoverageNotice(basemap: LibraryEntry | null, gpx: LoadedGPX | null, geoPos: LngLat | null): string {
  if (!basemap) return "";
  const notices = [];
  const b = basemap.bounds;
  if (gpx && !(contains(b, [gpx.bounds[0], gpx.bounds[1]]) && contains(b, [gpx.bounds[2], gpx.bounds[3]]))) {
    notices.push("Some GPX coordinates are outside the selected map’s bounds.");
  }
  if (geoPos && !contains(b, geoPos)) notices.push("Your location is outside the selected map’s bounds.");
  return notices.join(" ");
}

export function App() {
  const [view, setView] = useAtom(activeViewAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const [units, setUnits] = useAtom(unitsAtom);
  const [terrain3d, setTerrain3d] = useAtom(terrain3dAtom);
  const [qrTarget, setQRTarget] = useAtom(qrTargetAtom);
  const [layersOpen, setLayersOpen] = useAtom(layersOpenAtom);
  const [legendOpen, setLegendOpen] = useAtom(legendOpenAtom);
  const [searchPackID, setSearchPackID] = useAtom(searchPackIdAtom);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [{ attempt, LibraryView, ReferenceView }, setLazyViews] = useState(() => createLazyViews(0));
  const retryLazyViews = () => setLazyViews(prev => createLazyViews(prev.attempt + 1));

  const data = useApplianceData(view);
  const mapContainer = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const demsRef = useRef<LibraryEntry[]>([]);
  const terrain3dRef = useRef(terrain3d);

  const [pickMode, setPickMode] = useState<PickMode>("");
  const [searchPin, setSearchPin] = useState<SearchMatch | null>(null);
  const [previewOverride, setPreviewOverride] = useState<{ bounds: Bounds; title: string } | null>(null);

  const measureCtrl = useMeasureController();
  const geo = useGeolocation(
    useCallback((position: LngLat, follow: boolean) => {
      if (follow) engineRef.current?.jumpTo(position, 13);
    }, []),
  );

  const gpxCtrl = useGpxTrackController(engineRef);
  const routeCtrl = useRouteController(
    engineRef,
    data.capabilities?.routing,
    useCallback(() => {
      setLayersOpen(false);
      setView("map");
    }, [setLayersOpen, setView]),
  );
  const wpCtrl = useWaypointAndRecorderController({
    geo,
    units,
    applyGPX: gpxCtrl.applyGPX,
    saveTrack: gpxCtrl.saveTrack,
    onFallbackTrips: useCallback(() => setView("trips"), [setView]),
  });

  const showPreview = useCallback((bounds: Bounds, title: string, fit: boolean) => {
    setPreviewOverride({ bounds, title });
    if (fit) engineRef.current?.fitBounds(bounds, 13.5, 48);
  }, []);

  const drawHandlerRef = useRef<(bounds: Bounds, complete: boolean) => void>(() => {});
  const engine = useMapEngineLifecycle({
    mapContainer, engineRef, demsRef, terrain3dRef,
    entries: data.library?.entries, hasLibrary: Boolean(data.library), libraryUpdatedAt: data.libraryUpdatedAt, packs: data.packs, advisories: data.advisories,
    theme, units, measureActive: measureCtrl.active, onMeasurePoint: measureCtrl.addPoint,
    pickMode, setPickMode, onPickRouteCoord: routeCtrl.setPickedCoord,
    onPickWaypointCoord: lngLat => {
      wpCtrl.setPickedWaypoint(lngLat);
      wpCtrl.setWaypointStatus(NO_STATUS);
    },
    onDrawBBox: (bounds, complete) => drawHandlerRef.current(bounds, complete),
    onCloseSheetsForInspect: () => {
      setLayersOpen(false);
      if (typeof window !== "undefined" && window.innerWidth < 768) routeCtrl.setRouteOpen(false);
    },
    warmLazyViews,
  });

  const slicerCtrl = usePackSlicerController({
    basemap: engine.lib.basemap, viewState: engine.viewState,
    gpx: gpxCtrl.gpx, route: routeCtrl.route, searchPackID, setSearchPackID, showPreview,
  });

  const selectView = useCallback((next: View) => {
    setLayersOpen(false);
    if (next !== "map") engine.setInspection(null);
    if (next === "library" || next === "reference") {
      slicerCtrl.setDrawingBBox(false);
      measureCtrl.stop();
      setPickMode("");
    }
    setView(next);
  }, [engine, measureCtrl, setLayersOpen, setView, slicerCtrl]);

  const handleLayersOpenChange = useCallback((next: boolean) => {
    if (next) {
      engine.setInspection(null);
      if (typeof window !== "undefined" && window.innerWidth < 768) routeCtrl.setRouteOpen(false);
    }
    setLayersOpen(next);
  }, [engine, routeCtrl, setLayersOpen]);

  const handleToggleMeasure = useCallback(() => {
    if (!measureCtrl.active) {
      slicerCtrl.setDrawingBBox(false);
      setPickMode("");
      engine.setInspection(null);
    }
    measureCtrl.toggle();
  }, [engine, measureCtrl, slicerCtrl]);

  const startBBoxDraw = useCallback(() => {
    selectView("map");
    measureCtrl.stop();
    slicerCtrl.setSliceMode("bbox");
    setPickMode("");
    slicerCtrl.setDrawingBBox(true);
  }, [measureCtrl, selectView, slicerCtrl]);

  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const togglePalette = useCallback(() => setPaletteOpen(open => !open), []);

  const activeDraw = slicerCtrl.drawingBBox && (view === "map" || view === "trips");
  const effectivePreview = useMemo(
    () => (previewOverride && slicerCtrl.sliceMode === "corridor" && slicerCtrl.sliceTarget
      ? { ...previewOverride, bounds: slicerCtrl.sliceTarget }
      : previewOverride),
    [previewOverride, slicerCtrl.sliceMode, slicerCtrl.sliceTarget],
  );

  const visibleWaypoints = useMemo(
    () => (data.waypoints === null
      ? null
      : filterWaypoints(data.waypoints, wpCtrl.waypointFilterQuery, wpCtrl.waypointFilterCategory)),
    [data.waypoints, wpCtrl.waypointFilterQuery, wpCtrl.waypointFilterCategory],
  );
  const waypointFilterNote = wpCtrl.waypointFilterActive && data.waypoints !== null
    ? `${waypointFilterSummary(data.waypoints.length, visibleWaypoints?.length ?? 0)} · map filtered`
    : "";

  useMapFieldSync({
    engineRef, demsRef, terrain3dRef, theme, units, dems: engine.lib.dems, terrain3d, activeDraw,
    gpx: gpxCtrl.gpx, geoPosition: geo.position, searchPin, inspection: engine.inspection,
    route: routeCtrl.route, compareRoute: routeCtrl.compareOverlayRoute, routeStops: routeCtrl.stops, scrubPointStore: routeCtrl.scrubPointStore,
    measurePoints: measureCtrl.points, recorded: wpCtrl.recorded, waypoints: visibleWaypoints,
    preview: effectivePreview, drawnBounds: slicerCtrl.drawnBounds,
  });

  useExplorerShortcuts({
    view, selectView, qrTarget, setQRTarget, layersOpen, setLayersOpen, legendOpen, setLegendOpen,
    drawingBBox: slicerCtrl.drawingBBox, setDrawingBBox: slicerCtrl.setDrawingBBox,
    measureActive: measureCtrl.active, onStopMeasure: measureCtrl.stop,
    pickMode, setPickMode, inspection: engine.inspection, setInspection: engine.setInspection,
    routeOpen: routeCtrl.routeOpen, setRouteOpen: routeCtrl.setRouteOpen, searchInputRef,
    onCycleTheme: () => setTheme(current => (current === "day" ? "night" : "day")),
    onTogglePalette: togglePalette,
  });

  const bindDrawHandler = useCallback((bounds: Bounds, complete: boolean) => {
    slicerCtrl.setDrawnBounds(bounds);
    if (complete) {
      slicerCtrl.setDrawingBBox(false);
      slicerCtrl.setSliceStatus(NO_STATUS);
    }
  }, [slicerCtrl]);

  useLayoutEffect(() => {
    drawHandlerRef.current = bindDrawHandler;
  }, [bindDrawHandler]);

  const coverageNotice = useMemo(
    () => computeCoverageNotice(engine.lib.basemap, gpxCtrl.gpx, geo.position),
    [engine.lib.basemap, geo.position, gpxCtrl.gpx],
  );
  const routeToDestination = (lngLat: LngLat) => {
    engine.setInspection(null);
    routeCtrl.setRouteStop("end", lngLat);
  };
  const crosshairActive = Boolean(pickMode || activeDraw || measureCtrl.active);
  const paletteEntries = paletteOpen ? buildPaletteEntries(
    {
      view,
      theme,
      units,
      terrain3d,
      waypoints: data.waypoints,
      packs: data.packs,
      tracks: data.tracks,
      catalog: data.catalog,
      quickRegions: engine.lib.quickRegions,
      advisories: data.advisories,
      documents: data.documents,
    },
    {
      selectView,
      toggleTheme: () => setTheme(current => (current === "day" ? "night" : "day")),
      toggleUnits: () => setUnits(current => (current === "imperial" ? "metric" : "imperial")),
      toggleTerrain3d: () => setTerrain3d(current => !current),
      openLayers: () => {
        selectView("map");
        handleLayersOpenChange(true);
      },
      toggleMeasure: () => {
        selectView("map");
        handleToggleMeasure();
      },
      startBBoxDraw,
      searchPlaces: () => {
        selectView("map");
        requestAnimationFrame(() => searchInputRef.current?.focus());
      },
      openDirections: () => {
        selectView("map");
        routeCtrl.setRouteOpen(true);
      },
      showWaypoint: waypoint => {
        selectView("map");
        engineRef.current?.jumpTo([waypoint.lon, waypoint.lat], 14.5);
      },
      showPack: pack => {
        selectView("map");
        setSearchPackID(pack.id);
        showPreview(pack.bounds, pack.name || pack.id, true);
      },
      showTrack: track => {
        gpxCtrl.loadSavedTrack(track);
        selectView("map");
      },
      showRegion: region => {
        selectView("map");
        setPreviewOverride(null);
        engine.handleRegionJump(region);
      },
      openCatalogRegion: () => selectView("library"),
      showAdvisory: () => selectView("reference"),
      showDocument: () => selectView("reference"),
    },
  ) : EMPTY_PALETTE_ENTRIES;

  return (
    <div data-active-view={view} className="relative h-full w-full overflow-hidden bg-[var(--map-bg)]">
      <LiquidGlassDefs />
      <Rail view={view} onView={selectView} health={computeRigHealth(data.capabilities, data.libraryError)} expiredAdvisories={engine.lib.expiredAdvisories} onOpenPalette={openPalette} />
      <main className="relative h-full w-full overflow-hidden bg-[var(--map-bg)]">
        <div
          id="map"
          ref={mapContainer}
          inert={view === "library" || view === "reference"}
          data-picking={String(Boolean(pickMode))}
          data-measuring={String(measureCtrl.active)}
          data-drawing-bbox={String(activeDraw)}
          className={cx("absolute inset-0", crosshairActive && "[&_canvas]:cursor-crosshair")}
        />

        <MapChromeStage
          view={view} lib={engine.lib} basemapID={engine.basemapID} viewState={engine.viewState} cursorStore={engine.cursorStore}
          bannerMessage={data.libraryError || engine.mapMessage || engine.lib.emptyMessage}
          measureCtrl={measureCtrl} onToggleMeasure={handleToggleMeasure}
          activeDraw={activeDraw} drawnBounds={slicerCtrl.drawnBounds} drawnArea={slicerCtrl.drawnArea}
          effectivePreview={effectivePreview} onDismissPreview={() => setPreviewOverride(null)}
          onFinishDraw={() => slicerCtrl.setDrawingBBox(false)} onStartRedraw={() => slicerCtrl.setDrawingBBox(true)}
          onClearDraw={() => { slicerCtrl.setDrawnBounds(null); slicerCtrl.setDrawingBBox(false); }}
          layersOpen={layersOpen} onLayersOpenChange={handleLayersOpenChange}
          legendOpen={legendOpen} onToggleLegend={() => setLegendOpen(!legendOpen)}
          theme={theme} onTheme={setTheme} units={units} onUnits={setUnits} terrain3d={terrain3d} onTerrain3d={setTerrain3d}
          pickMode={pickMode} onPickMode={mode => { if (mode) measureCtrl.stop(); setPickMode(mode); }}
          searchPackID={searchPackID} onSearchPackID={setSearchPackID} searchInputRef={searchInputRef}
          searchCapability={data.capabilities?.search} packs={data.packs}
          onSelectSearchMatch={match => { setSearchPin(match); engineRef.current?.jumpTo([match.longitude, match.latitude], 13.2); }}
          onPinMatch={wpCtrl.pinSearchResult} routeCtrl={routeCtrl}
          onSliceRoute={() => { slicerCtrl.setSliceMode(gpxCtrl.gpx || routeCtrl.route ? "corridor" : "viewport"); selectView("trips"); }}
          geo={geo} coverageNotice={coverageNotice} waypointFilterNote={waypointFilterNote}
          onClearWaypointFilter={wpCtrl.clearWaypointFilter} recorder={wpCtrl.recorder}
          inspection={engine.inspection} onDismissInspector={() => engine.setInspection(null)}
          onRouteToDestination={routeToDestination} onSaveInspectedWaypoint={wpCtrl.saveInspectedWaypoint}
          onMountBasemap={entry => void engine.mountBasemap(entry)} onControl={engine.setControl}
          onSelectRegion={region => { setPreviewOverride(null); engine.handleRegionJump(region); }}
        />

        {view === "trips" && (
          <ConnectedTripsWorkspace
            engineRef={engineRef}
            activeDraw={activeDraw}
            pickMode={pickMode}
            setPickMode={mode => {
              if (mode) measureCtrl.stop();
              setPickMode(mode);
            }}
            packs={data.packs}
            waypoints={data.waypoints}
            tracks={data.tracks}
            slicerCtrl={slicerCtrl}
            wpCtrl={wpCtrl}
            gpxCtrl={gpxCtrl}
            showPreview={showPreview}
            setQRTarget={setQRTarget}
            onRouteToEnd={routeToDestination}
            onClose={() => {
              slicerCtrl.setDrawingBBox(false);
              selectView("map");
            }}
          />
        )}

        <SecondaryFullScreenView
          key={attempt}
          view={view}
          onRetry={retryLazyViews}
          onBack={() => {
            retryLazyViews();
            selectView("map");
          }}
        >
          {view === "library" ? (
            <LibraryView
              connectionError={data.libraryError}
              entries={engine.lib.entries}
              unavailable={data.library?.unavailable.length ?? 0}
              collections={data.collections?.collections ?? null}
              activeCollection={data.collections?.active}
              catalog={data.catalog}
              drawnBounds={slicerCtrl.drawnBounds}
              onStartBBoxDraw={startBBoxDraw}
              onPreview={(bounds, title) => {
                selectView("map");
                showPreview(bounds, title, true);
              }}
              onAcquired={data.invalidateAll}
              onClose={() => selectView("map")}
            />
          ) : (
            <ReferenceView
              connectionError={data.libraryError}
              advisories={data.advisories}
              documents={data.documents}
              discovery={data.discovery}
              capabilities={data.capabilities}
              onShowQR={setQRTarget}
              onClose={() => selectView("map")}
            />
          )}
        </SecondaryFullScreenView>

        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} entries={paletteEntries} />
        {qrTarget && <QrModal target={qrTarget} onClose={() => setQRTarget(null)} />}
      </main>
    </div>
  );
}
