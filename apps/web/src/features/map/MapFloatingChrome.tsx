import { type ReactNode, type RefObject, Suspense } from "react";
import type { View } from "@/components/chrome/Rail";
import type { QRTarget } from "@/features/rig/QrModal";
import { TripsPanel } from "@/features/trips/TripsPanel";
import { RoutePanel, SearchOmnibox, type PickMode, type RouteStopDraft } from "./Cockpit";
import type { LayerControl, MapEngine, ViewState } from "./engine";
import { FeatureInspector } from "./FeatureInspector";
import { FieldHud, type RecorderView } from "./FieldHud";
import { LayersPopover } from "./LayersPopover";
import type { useClassifiedLibrary } from "./useApplianceData";
import {
  NO_STATUS,
  type Status,
  type useGpxTrackController,
  type useMeasureController,
  type usePackSlicerController,
  type useRouteController,
  type useWaypointAndRecorderController,
} from "./useFieldControllers";
import type { useGeolocation } from "./useGeolocation";
import type { Bounds, Capability, Costing, LibraryEntry, LngLat, Pack, RouteResponse, SearchMatch, Track, Waypoint } from "@/lib/api";
import type { Theme } from "@/lib/cartography";
import { bearingDeg, boundsMetrics, contains, formatBearing, formatBoxSummary, formatDistance, pathKm, type QuickRegion, type Units } from "@/lib/geo";
import type { FeatureInspection } from "@/lib/inspector";
import { cx } from "@/components/ui/primitives";
import { LoadBoundary } from "@/components/ui/LoadBoundary";
import type { ValueStore } from "@/lib/store";

type BoundsMetrics = ReturnType<typeof boundsMetrics>;

export function MapTopLeftOverlay({
  searchCapability,
  packs,
  searchPackID,
  activeRegionLabel,
  onPackIDChange,
  searchInputRef,
  getViewBounds,
  onSelectMatch,
  onRouteStopMatch,
  onPinMatch,
  routeOpen,
  onToggleRoute,
  costing,
  onCosting,
  units,
  stops,
  onChangeStop,
  onAddStop,
  onRemoveStop,
  onMoveStop,
  pickMode,
  onPick,
  onSubmitRoute,
  onSwapStops,
  onClearRoute,
  onExportGPX,
  onSliceRoute,
  onScrubPoint,
  onCloseRoute,
  routeBusy,
  routeStatus,
  route,
  compareOpen,
  compareRoutes,
  compareBusy,
  compareStatus,
  compareOverlayCosting,
  onToggleCompare,
  onToggleCompareOverlay,
  onUseComparedRoute,
  disclaimer,
}: {
  searchCapability: Capability | undefined;
  packs: Pack[] | null;
  searchPackID: string;
  activeRegionLabel: string | null;
  onPackIDChange(id: string): void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  getViewBounds(): Bounds | null;
  onSelectMatch(match: SearchMatch): void;
  onRouteStopMatch(stop: "start" | "end", match: SearchMatch): void;
  onPinMatch(match: SearchMatch): Promise<Status>;
  routeOpen: boolean;
  onToggleRoute(): void;
  costing: Costing;
  onCosting(costing: Costing): void;
  units: Units;
  stops: RouteStopDraft[];
  onChangeStop(id: string, next: string): void;
  onAddStop(): void;
  onRemoveStop(id: string): void;
  onMoveStop(id: string, direction: -1 | 1): void;
  pickMode: PickMode;
  onPick(mode: PickMode): void;
  onSubmitRoute(stopTexts?: string[]): void;
  onSwapStops(): void;
  onClearRoute(): void;
  onExportGPX(): string;
  onSliceRoute(): void;
  onScrubPoint(point: LngLat | null): void;
  onCloseRoute(): void;
  routeBusy: boolean;
  routeStatus: Status;
  route: RouteResponse | null;
  compareOpen: boolean;
  compareRoutes: RouteResponse[];
  compareBusy: boolean;
  compareStatus: Status;
  compareOverlayCosting: Costing | null;
  onToggleCompare(): void;
  onToggleCompareOverlay(costing: Costing): void;
  onUseComparedRoute(route: RouteResponse): void;
  disclaimer: string;
}) {
  return (
    <div className="pointer-events-auto absolute left-3 top-3 z-30 flex w-[calc(100vw-76px)] flex-col gap-2.5 sm:left-4 sm:top-3.5 sm:w-[336px] lg:w-[300px] xl:w-[348px]">
      <SearchOmnibox
        capability={searchCapability}
        packs={packs}
        packID={searchPackID}
        activeRegionLabel={activeRegionLabel}
        onPackIDChange={onPackIDChange}
        inputRef={searchInputRef}
        getViewBounds={getViewBounds}
        onSelect={onSelectMatch}
        onRouteStop={onRouteStopMatch}
        onPin={onPinMatch}
        routeOpen={routeOpen}
        onToggleRoute={onToggleRoute}
      />
      {routeOpen && (
        <RoutePanel
          costing={costing}
          onCosting={onCosting}
          units={units}
          stops={stops}
          onChangeStop={onChangeStop}
          onAddStop={onAddStop}
          onRemoveStop={onRemoveStop}
          onMoveStop={onMoveStop}
          pickMode={pickMode}
          onPick={onPick}
          onSubmit={onSubmitRoute}
          onSwap={onSwapStops}
          onClear={onClearRoute}
          onExportGPX={onExportGPX}
          onSlice={onSliceRoute}
          onScrubPoint={onScrubPoint}
          onClose={onCloseRoute}
          busy={routeBusy}
          status={routeStatus}
          route={route}
          compareOpen={compareOpen}
          compareRoutes={compareRoutes}
          compareBusy={compareBusy}
          compareStatus={compareStatus}
          compareOverlayCosting={compareOverlayCosting}
          onToggleCompare={onToggleCompare}
          onToggleCompareOverlay={onToggleCompareOverlay}
          onUseComparedRoute={onUseComparedRoute}
          disclaimer={disclaimer}
        />
      )}
    </div>
  );
}

export function ConnectedTripsWorkspace({
  engineRef,
  activeDraw,
  pickMode,
  setPickMode,
  packs,
  waypoints,
  tracks,
  slicerCtrl,
  wpCtrl,
  gpxCtrl,
  showPreview,
  setQRTarget,
  onRouteToEnd,
  onClose,
}: {
  engineRef: RefObject<MapEngine | null>;
  activeDraw: boolean;
  pickMode: PickMode;
  setPickMode(mode: PickMode): void;
  packs: Pack[] | null;
  waypoints: Waypoint[] | null;
  tracks: Track[] | null;
  slicerCtrl: ReturnType<typeof usePackSlicerController>;
  wpCtrl: ReturnType<typeof useWaypointAndRecorderController>;
  gpxCtrl: ReturnType<typeof useGpxTrackController>;
  showPreview(bounds: Bounds, title: string, fit: boolean): void;
  setQRTarget(target: QRTarget | null): void;
  onRouteToEnd(lngLat: LngLat): void;
  onClose(): void;
}) {
  return (
    <TripsPanel
      onClose={onClose}
      slicer={{
        mode: slicerCtrl.sliceMode,
        onMode: mode => {
          slicerCtrl.setSliceMode(mode);
          slicerCtrl.setSliceStatus(NO_STATUS);
          if (mode === "bbox") {
            setPickMode("");
            slicerCtrl.setDrawingBBox(!slicerCtrl.drawnBounds);
          } else {
            slicerCtrl.setDrawingBBox(false);
          }
        },
        bufferKm: slicerCtrl.bufferKm,
        onBuffer: slicerCtrl.setBufferKm,
        drawingBBox: activeDraw,
        drawnBounds: slicerCtrl.drawnBounds,
        onToggleDraw: () => {
          setPickMode("");
          slicerCtrl.setDrawingBBox(!activeDraw);
        },
        onClearDraw: () => {
          slicerCtrl.setDrawnBounds(null);
          slicerCtrl.setDrawingBBox(true);
        },
        target: slicerCtrl.sliceTarget,
        targetHint: slicerCtrl.targetHint,
        onPreview: () => {
          if (!slicerCtrl.sliceTarget) {
            const msg = slicerCtrl.sliceMode === "bbox"
              ? "Draw a bounding box on the map before previewing."
              : "Load a GPX track or open a map view before previewing.";
            return slicerCtrl.setSliceStatus({ text: msg, error: true });
          }
          slicerCtrl.setSliceStatus(NO_STATUS);
          if (slicerCtrl.sliceMode === "bbox") engineRef.current?.fitBounds(slicerCtrl.sliceTarget, 13.5, 48);
          else showPreview(slicerCtrl.sliceTarget, "Pack slice preview", true);
        },
        onSlice: slicerCtrl.slicePack,
        busy: slicerCtrl.sliceBusy,
        status: slicerCtrl.sliceStatus,
        packs,
        onShowPack: pack => showPreview(pack.bounds, pack.name || pack.id, true),
        onShowPackQR: (pack, manifestURL) => setQRTarget({
          title: pack.name || pack.id,
          subtitle: `Offline trip pack manifest · ${pack.placeCount} places`,
          urls: [{ label: "Manifest", url: manifestURL }],
        }),
        onDeletePack: slicerCtrl.deletePack,
      }}
      waypoints={{
        waypoints,
        filterQuery: wpCtrl.waypointFilterQuery,
        filterCategory: wpCtrl.waypointFilterCategory,
        onFilterQuery: wpCtrl.setWaypointFilterQuery,
        onFilterCategory: wpCtrl.setWaypointFilterCategory,
        onClearFilter: wpCtrl.clearWaypointFilter,
        picked: wpCtrl.pickedWaypoint,
        picking: pickMode === "waypoint",
        onPick: () => {
          slicerCtrl.setDrawingBBox(false);
          setPickMode(pickMode === "waypoint" ? "" : "waypoint");
        },
        onCancelPick: () => {
          wpCtrl.setPickedWaypoint(null);
          if (pickMode === "waypoint") setPickMode("");
        },
        onCreate: wpCtrl.createWaypoint,
        onUpdate: wpCtrl.updateWaypoint,
        onFly: waypoint => engineRef.current?.jumpTo([waypoint.lon, waypoint.lat], 13.4),
        onRouteTo: waypoint => onRouteToEnd([waypoint.lon, waypoint.lat]),
        onDelete: wpCtrl.deleteWaypoint,
        status: wpCtrl.waypointStatus,
      }}
      tracks={{
        gpxName: gpxCtrl.gpx?.name ?? null,
        gpxSaved: Boolean(tracks?.some(track => track.gpx === gpxCtrl.gpx?.xml)),
        gpxStatus: gpxCtrl.gpxStatus,
        gpxTelemetry: gpxCtrl.gpx?.telemetry ?? null,
        onFile: file => void gpxCtrl.openGPXFile(file),
        onFocus: () => gpxCtrl.gpx && engineRef.current?.fitBounds(gpxCtrl.gpx.bounds, 15, 36),
        onClear: gpxCtrl.clearGPX,
        saveName: gpxCtrl.trackSaveName,
        onSaveName: gpxCtrl.setTrackSaveName,
        onSave: gpxCtrl.saveCurrentGPX,
        saveStatus: gpxCtrl.trackStatus,
        tracks,
        onLoad: gpxCtrl.loadSavedTrack,
        onDelete: gpxCtrl.deleteTrack,
      }}
    />
  );
}

export function MapStatusBanners({
  mapChrome,
  shiftedForTrips,
  bannerMessage,
  measurePoints,
  onClearMeasure,
  activeDraw,
  drawnBounds,
  drawnArea,
  units,
  onFinishDraw,
  onStartRedraw,
  onClearDraw,
  preview,
  onDismissPreview,
  waypointFilterNote,
  onClearWaypointFilter,
  outsideCoverage,
  credit,
}: {
  mapChrome: boolean;
  shiftedForTrips: boolean;
  bannerMessage: string;
  measurePoints: LngLat[];
  onClearMeasure(): void;
  activeDraw: boolean;
  drawnBounds: Bounds | null;
  drawnArea: BoundsMetrics | null;
  units: Units;
  onFinishDraw(): void;
  onStartRedraw(): void;
  onClearDraw(): void;
  preview: { bounds: Bounds; title: string } | null;
  onDismissPreview(): void;
  waypointFilterNote: string;
  onClearWaypointFilter(): void;
  outsideCoverage: boolean;
  credit: { text: string; href: string } | null;
}) {
  return (
    <>
      {mapChrome ? (
        <div
          className={cx(
            "pointer-events-none absolute top-[62px] z-20 flex max-w-[min(460px,calc(100vw-112px))] -translate-x-1/2 flex-col items-center gap-1.5 max-sm:top-[58px]",
            shiftedForTrips ? "left-1/2 sm:left-[calc(50%+192px)]" : "left-1/2",
          )}
        >
          <p id="map-message" role="status" hidden={!bannerMessage} className="glass-capsule pointer-events-auto m-0 px-3.5 py-1.5 text-[12px] font-medium text-fg">
            {bannerMessage}
          </p>
          <MeasureReadoutBanner points={measurePoints} units={units} onClear={onClearMeasure} />
          {(activeDraw || drawnBounds) && (
            <BBoxDrawBanner
              activeDraw={activeDraw}
              drawnArea={drawnArea}
              units={units}
              onFinish={onFinishDraw}
              onRedraw={onStartRedraw}
              onClear={onClearDraw}
            />
          )}
          {preview && (
            <div id="preview-banner" role="status" className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]">
              <span id="preview-banner-text" className="min-w-0 truncate"><strong className="font-semibold text-fg">{preview.title}</strong></span>
              <button id="preview-banner-dismiss" type="button" className="btn btn-sm" onClick={onDismissPreview}>Clear</button>
            </div>
          )}
          <p id="coverage-banner" role="status" hidden={!outsideCoverage} className="glass-capsule pointer-events-auto m-0 px-3.5 py-1.5 text-[12px] font-medium text-warn-fg">
            Outside installed coverage · Local tiles stop at the boundary
          </p>
          {waypointFilterNote && (
            <div id="waypoint-filter-banner" role="status" className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]">
              <span id="waypoint-filter-banner-text" className="min-w-0 truncate">{waypointFilterNote}</span>
              <button id="waypoint-filter-banner-clear" type="button" className="btn btn-sm" onClick={onClearWaypointFilter}>Clear</button>
            </div>
          )}
        </div>
      ) : (
        <div className="pointer-events-none sr-only" aria-hidden="true">
          <p id="map-message" hidden />
          <p id="coverage-banner" hidden />
        </div>
      )}

      {credit ? (
        <a
          id="credit"
          href={credit.href}
          title={credit.text}
          className="absolute bottom-2 right-4 z-10 max-w-[min(340px,32%)] truncate rounded-full bg-panel-heavy px-2.5 py-0.5 text-[11px] text-fg-2 backdrop-blur-md hover:text-fg max-lg:hidden"
        >
          {credit.text}
        </a>
      ) : (
        <span id="credit" hidden />
      )}
    </>
  );
}

function MeasureReadoutBanner({
  points,
  units,
  onClear,
}: {
  points: LngLat[];
  units: Units;
  onClear(): void;
}) {
  if (points.length < 2) return null;
  const legs = points.length - 1;
  const totalKm = pathKm(points);
  const lastBearing = bearingDeg(points[points.length - 2]!, points[points.length - 1]!);
  return (
    <div
      id="measure-readout"
      role="status"
      data-leg-count={String(legs)}
      data-distance-km={totalKm.toFixed(6)}
      data-bearing-deg={lastBearing.toFixed(2)}
      data-units={units}
      className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]"
    >
      <span className="num min-w-0 truncate font-medium text-fg">
        {formatDistance(totalKm, units)} · {formatBearing(lastBearing)}
        <span className="ml-1.5 font-normal text-fg-3">({legs} {legs === 1 ? "leg" : "legs"})</span>
      </span>
      <button id="measure-clear" type="button" className="btn btn-sm btn-subtle" onClick={onClear}>
        Clear
      </button>
    </div>
  );
}

function BBoxDrawBanner({
  activeDraw,
  drawnArea,
  units,
  onFinish,
  onRedraw,
  onClear,
}: {
  activeDraw: boolean;
  drawnArea: BoundsMetrics | null;
  units: Units;
  onFinish(): void;
  onRedraw(): void;
  onClear(): void;
}) {
  return (
    <div id="bbox-draw-banner" role="status" className="glass-capsule pointer-events-auto flex max-w-full items-center gap-2 px-3.5 py-1.5 text-[12px]">
      <span className="num min-w-0 truncate text-fg">
        {activeDraw && !drawnArea ? (
          "Drag on the map to select pack bounds"
        ) : drawnArea ? (
          <>Selected box · <strong className="font-semibold text-accent">{formatBoxSummary(drawnArea, units)}</strong></>
        ) : (
          "Bounding box ready"
        )}
      </span>
      {activeDraw ? (
        <button type="button" className="btn btn-sm btn-primary" onClick={onFinish}>Done</button>
      ) : (
        <>
          <button type="button" className="btn btn-sm" onClick={onRedraw}>Redraw</button>
          <button type="button" className="btn btn-sm btn-subtle" onClick={onClear}>Clear</button>
        </>
      )}
    </div>
  );
}

export function SecondaryFullScreenView({
  view,
  onRetry,
  onBack,
  children,
}: {
  view: View;
  onRetry(): void;
  onBack(): void;
  children: ReactNode;
}) {
  if (view !== "library" && view !== "reference") return null;
  return (
    <LoadBoundary onRetry={onRetry} onBack={onBack}>
      <Suspense fallback={<div className="absolute inset-0 z-30 bg-bg" aria-busy="true" />}>
        {children}
      </Suspense>
    </LoadBoundary>
  );
}

export function MapChromeStage({
  view,
  lib,
  basemapID,
  viewState,
  cursorStore,
  bannerMessage,
  measureCtrl,
  onToggleMeasure,
  activeDraw,
  drawnBounds,
  drawnArea,
  effectivePreview,
  onDismissPreview,
  onClearDraw,
  onFinishDraw,
  onStartRedraw,
  layersOpen,
  onLayersOpenChange,
  legendOpen,
  onToggleLegend,
  theme,
  onTheme,
  units,
  onUnits,
  terrain3d,
  onTerrain3d,
  pickMode,
  onPickMode,
  searchPackID,
  onSearchPackID,
  searchInputRef,
  searchCapability,
  packs,
  onSelectSearchMatch,
  onPinMatch,
  routeCtrl,
  onSliceRoute,
  geo,
  coverageNotice,
  waypointFilterNote,
  onClearWaypointFilter,
  recorder,
  inspection,
  onDismissInspector,
  onRouteToDestination,
  onSaveInspectedWaypoint,
  onMountBasemap,
  onControl,
  onSelectRegion,
}: {
  view: View;
  lib: ReturnType<typeof useClassifiedLibrary>;
  basemapID: string | null;
  viewState: ViewState | null;
  cursorStore: ValueStore<LngLat | null>;
  bannerMessage: string;
  measureCtrl: ReturnType<typeof useMeasureController>;
  onToggleMeasure(): void;
  activeDraw: boolean;
  drawnBounds: Bounds | null;
  drawnArea: BoundsMetrics | null;
  effectivePreview: { bounds: Bounds; title: string } | null;
  onDismissPreview(): void;
  onClearDraw(): void;
  onFinishDraw(): void;
  onStartRedraw(): void;
  layersOpen: boolean;
  onLayersOpenChange(open: boolean): void;
  legendOpen: boolean;
  onToggleLegend(): void;
  theme: Theme;
  onTheme(theme: Theme): void;
  units: Units;
  onUnits(units: Units): void;
  terrain3d: boolean;
  onTerrain3d(next: boolean): void;
  pickMode: PickMode;
  onPickMode(mode: PickMode): void;
  searchPackID: string;
  onSearchPackID(id: string): void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchCapability: Capability | undefined;
  packs: Pack[] | null;
  onSelectSearchMatch(match: SearchMatch): void;
  onPinMatch(match: SearchMatch): Promise<Status>;
  routeCtrl: ReturnType<typeof useRouteController>;
  onSliceRoute(): void;
  geo: ReturnType<typeof useGeolocation>;
  coverageNotice: string;
  waypointFilterNote: string;
  onClearWaypointFilter(): void;
  recorder: RecorderView;
  inspection: FeatureInspection | null;
  onDismissInspector(): void;
  onRouteToDestination(lngLat: LngLat): void;
  onSaveInspectedWaypoint(inspected: FeatureInspection): Promise<boolean>;
  onMountBasemap(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, control: LayerControl): void;
  onSelectRegion(region: QuickRegion): void;
}) {
  const mapChrome = view === "map" || view === "trips";
  const outsideCoverage = Boolean(lib.basemap && viewState && !contains(lib.basemap.bounds, viewState.center));

  const toggleRoute = () => {
    const next = !routeCtrl.routeOpen;
    if (next && typeof window !== "undefined" && window.innerWidth < 768) {
      onLayersOpenChange(false);
      onDismissInspector();
    }
    routeCtrl.setRouteOpen(next);
  };

  return (
    <>
      {view === "map" && (
        <MapTopLeftOverlay
          searchCapability={searchCapability}
          packs={packs}
          searchPackID={searchPackID}
          activeRegionLabel={lib.activeRegion?.label ?? null}
          onPackIDChange={onSearchPackID}
          searchInputRef={searchInputRef}
          getViewBounds={() => viewState?.bounds ?? null}
          onSelectMatch={onSelectSearchMatch}
          onRouteStopMatch={(stop, match) => {
            onDismissInspector();
            routeCtrl.setRouteStop(stop, [match.longitude, match.latitude]);
          }}
          onPinMatch={onPinMatch}
          routeOpen={routeCtrl.routeOpen}
          onToggleRoute={toggleRoute}
          costing={routeCtrl.costing}
          onCosting={routeCtrl.setCosting}
          units={units}
          stops={routeCtrl.stops}
          onChangeStop={routeCtrl.changeStop}
          onAddStop={routeCtrl.addStop}
          onRemoveStop={routeCtrl.removeStop}
          onMoveStop={routeCtrl.moveStop}
          pickMode={pickMode}
          onPick={onPickMode}
          onSubmitRoute={routeCtrl.submitRoute}
          onSwapStops={routeCtrl.swapStops}
          onClearRoute={routeCtrl.clearRoute}
          onExportGPX={routeCtrl.exportRouteGPX}
          onSliceRoute={onSliceRoute}
          onScrubPoint={routeCtrl.setScrubPoint}
          onCloseRoute={() => routeCtrl.setRouteOpen(false)}
          routeBusy={routeCtrl.routeBusy}
          routeStatus={routeCtrl.effectiveStatus}
          route={routeCtrl.route}
          compareOpen={routeCtrl.compareOpen}
          compareRoutes={routeCtrl.compareRoutes}
          compareBusy={routeCtrl.compareBusy}
          compareStatus={routeCtrl.compareStatus}
          compareOverlayCosting={routeCtrl.compareOverlayCosting}
          onToggleCompare={routeCtrl.toggleCompare}
          onToggleCompareOverlay={routeCtrl.toggleCompareOverlay}
          onUseComparedRoute={routeCtrl.useComparedRoute}
          disclaimer={routeCtrl.disclaimer}
        />
      )}

      {mapChrome && (
        <div className="pointer-events-auto absolute right-3 top-3 z-30 sm:right-4 sm:top-3.5">
          <LayersPopover
            basemaps={lib.basemaps}
            rasters={lib.rasters}
            dems={lib.dems}
            overlays={lib.overlays}
            activeBasemap={basemapID}
            viewBounds={viewState?.bounds ?? null}
            controls={lib.controls}
            open={layersOpen}
            onOpenChange={onLayersOpenChange}
            onDismissInspector={onDismissInspector}
            onSelectBasemap={onMountBasemap}
            onControl={onControl}
            emptyMessage={lib.emptyMessage}
            regions={lib.quickRegions}
            activeRegionID={lib.activeRegionID}
            onSelectRegion={onSelectRegion}
            theme={theme}
            onTheme={onTheme}
            terrain3d={terrain3d}
            onTerrain3d={onTerrain3d}
            measure={{ active: measureCtrl.active, onToggle: onToggleMeasure }}
            locate={{ pending: geo.pending, active: Boolean(geo.position), onLocate: geo.locate, onClear: geo.clear }}
            follow={{ active: geo.follow, onToggle: geo.toggleFollow }}
          />
        </div>
      )}

      <MapStatusBanners
        mapChrome={mapChrome}
        shiftedForTrips={view === "trips"}
        bannerMessage={bannerMessage}
        measurePoints={measureCtrl.points}
        onClearMeasure={measureCtrl.clear}
        activeDraw={activeDraw}
        drawnBounds={drawnBounds}
        drawnArea={drawnArea}
        units={units}
        onFinishDraw={onFinishDraw}
        onStartRedraw={onStartRedraw}
        onClearDraw={onClearDraw}
        preview={effectivePreview}
        onDismissPreview={onDismissPreview}
        waypointFilterNote={waypointFilterNote}
        onClearWaypointFilter={onClearWaypointFilter}
        outsideCoverage={outsideCoverage}
        credit={lib.credit}
      />

      {mapChrome && inspection && (
        <FeatureInspector
          inspection={inspection}
          units={units}
          onClose={onDismissInspector}
          onRouteTo={onRouteToDestination}
          onSaveWaypoint={onSaveInspectedWaypoint}
        />
      )}

      {mapChrome && (
        <FieldHud
          hidden={view === "trips"}
          shifted={view === "trips"}
          cursorStore={cursorStore}
          fallbackCoords={viewState?.center ?? null}
          zoom={viewState?.zoom ?? null}
          units={units}
          onUnits={onUnits}
          locateStatus={geo.status}
          tracking={geo.follow || geo.recording}
          coverageNotice={coverageNotice}
          accessVisible={lib.accessVisible}
          legendOpen={legendOpen}
          onToggleLegend={onToggleLegend}
          recorder={recorder}
        />
      )}
    </>
  );
}
