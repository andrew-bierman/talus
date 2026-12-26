import * as maplibregl from "/vendor/maplibre-gl.mjs";
import type { GeoJSONSource, LayerSpecification, VectorTileSource, Map as MapLibreMap, PointLike, SourceSpecification, StyleSpecification } from "maplibre-gl";
import type { Bounds, LibraryEntry, LngLat } from "@/lib/api";
import {
  basemapLayers, basemapPaint, demSourceID, demSourceSpec, fieldLayers, FIELD_SOURCES, glyphTemplateURL, overlayOpacityPaint, overlayStyle, overlayThemePaint,
  PALETTES, rasterLayerID, selectDemForView, TERRAIN_3D_EXAGGERATION, TERRAIN_3D_FALLBACK_PITCH, TERRAIN_3D_PITCH,
  type BasemapLayerMeta, type BasemapStyle, type FieldSourceID, type Glyphs, type OverlaySource, type Theme,
} from "@/lib/cartography";
import { canonicalBounds, featureCollection, normalizeBounds, wrapLng, type FeatureCollection, type Units } from "@/lib/geo";
import { buildFeatureInspection, type FeatureInspection } from "@/lib/inspector";

export interface LayerControl {
  visible: boolean;
  opacity: number;
}

export interface MountOptions {
  basemap: LibraryEntry;
  basemapControl: LayerControl;
  rasters: { entry: LibraryEntry; control: LayerControl }[];
  dems?: LibraryEntry[];
  overlays: { entry: LibraryEntry; control: LayerControl }[];
  theme: Theme;
  glyphs: Glyphs | null;
  units?: Units;
  terrain3d?: boolean;
  /** Stay where the map is instead of framing the basemap. */
  keepView?: boolean;
}

export interface ViewState {
  center: LngLat;
  zoom: number;
  bounds: Bounds;
}

export type { FeatureInspection as Inspection };

export interface EngineEvents {
  ready(): void;
  error(message: string): void;
  view(state: ViewState): void;
  cursor(lngLat: LngLat | null): void;
  click(lngLat: LngLat, inspection: FeatureInspection | null): void;
  drawBBox(bounds: Bounds, complete: boolean): void;
}

const RASTER_TILE_TYPES = new Set([2, 3, 4, 5]); // PNG, JPEG, WebP, AVIF
const absolute = (path: string) => new URL(path, location.href).href;

// Tile and archive reads surface the browser's own fetch failure text.
export function isConnectionFailure(message: string): boolean {
  // A proxy answers 502 or 504 for a sleeping rig. PMTiles words that as
  // "Bad response code: 502" and MapLibre as "AJAXError: Bad Gateway (502): <url>".
  return /failed to fetch|networkerror|load failed|network connection was lost|response code: 50[24]\b|\(50[24]\):/i.test(message);
}

type PMTilesModule = NonNullable<Window["pmtiles"]>;
type Reader = InstanceType<PMTilesModule["PMTiles"]>;

export class MapEngine {
  private map: MapLibreMap | null = null;
  private generation = 0;
  private fields = new Map<FieldSourceID, FeatureCollection>();
  private basemapMeta: BasemapLayerMeta[] = [];
  private overlayLayers = new Map<string, string[]>();
  private overlayEntryByLayer = new Map<string, LibraryEntry>();
  private overlayEntries: LibraryEntry[] = [];
  private failedSources = new Set<string>();
  private dems: LibraryEntry[] = [];
  private terrain3d = false;
  private mapLoaded = false;
  private cursorFrame = 0;
  private drawMode = false;
  private theme: Theme = "day";
  private units: Units = "imperial";
  private scaleControl: maplibregl.ScaleControl | null = null;
  private suppressClickUntil = 0;
  private detachDrawListeners: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(private readonly container: HTMLElement, private readonly events: EngineEvents) {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.map?.resize());
      this.resizeObserver.observe(this.container);
    }
  }

  async mount(options: MountOptions): Promise<void> {
    const generation = ++this.generation;
    try {
      await this.build(options, generation);
    } catch (error) {
      // A slow failure of an abandoned region must not report over its successor.
      if (generation === this.generation) throw error;
    }
  }

  private async build(options: MountOptions, generation: number): Promise<void> {
    this.theme = options.theme;
    if (options.units) this.units = options.units;
    this.dems = options.dems ? [...options.dems] : [];
    if (options.terrain3d !== undefined) this.terrain3d = options.terrain3d;
    const pm = window.pmtiles;
    if (!pm) throw new Error("Local mapping assets are missing. Run bun run assets.");
    const view = options.keepView && this.map
      ? { center: this.map.getCenter(), zoom: this.map.getZoom(), bearing: this.map.getBearing(), pitch: this.map.getPitch() }
      : null;
    this.remove();

    // Every mount gets new readers, because PMTiles caches failed reads. The
    // map then reuses these, so no header is fetched twice.
    const protocol = new pm.Protocol();
    const open = (url: string): Reader => {
      const reader = new pm.PMTiles(url);
      protocol.add(reader);
      return reader;
    };

    const archiveURL = absolute(`/archives/${options.basemap.id}`);
    const archive = open(archiveURL);
    const [header, overlays] = await Promise.all([
      archive.getHeader(),
      Promise.all(options.overlays.map(({ entry, control }) => this.resolveOverlay(entry, control, open))),
    ]);
    const vector = header.tileType === pm.TileType.Mvt;
    if (!vector && !RASTER_TILE_TYPES.has(header.tileType)) throw new Error("This tile encoding has no preview.");

    const metadata = vector ? ((await archive.getMetadata()) as { vector_layers?: { id: string }[] }) : null;
    if (generation !== this.generation) return;
    maplibregl.addProtocol("pmtiles", protocol.tile);

    const activeTheme = this.theme;
    const { visible, opacity } = options.basemapControl;
    let base: BasemapStyle;
    if (vector) {
      base = basemapLayers((metadata?.vector_layers ?? []).map(layer => layer.id), activeTheme, visible, opacity, options.glyphs);
      if (base.underlay.length + base.overlay.length === 0) throw new Error("This vector archive has no layer metadata.");
    } else {
      base = {
        underlay: [{ id: "imagery", type: "raster", source: "archive", layout: { visibility: visible ? "visible" : "none" }, paint: { "raster-opacity": opacity } }],
        overlay: [],
        labels: [],
        meta: [{ id: "imagery", name: "imagery", kind: "raster" }],
      };
    }

    const sources: Record<string, SourceSpecification> = {
      archive: { type: vector ? "vector" : "raster", url: `pmtiles://${archiveURL}` },
    };
    const imagery: LayerSpecification[] = [];
    const terrain: LayerSpecification[] = [];
    for (const { entry, control } of options.rasters) {
      const id = `raster-${entry.id}`;
      sources[id] = { type: "raster", url: `pmtiles://${absolute(`/archives/${entry.id}`)}` };
      const layer: LayerSpecification = {
        id: rasterLayerID(entry), type: "raster", source: id,
        layout: { visibility: control.visible ? "visible" : "none" }, paint: { "raster-opacity": control.opacity },
      };
      (entry.role === "terrain" ? terrain : imagery).push(layer);
    }
    for (const dem of this.dems) {
      sources[demSourceID(dem)] = demSourceSpec(dem, location.origin);
    }
    const contourLayers: LayerSpecification[] = [];
    const accessLayers: LayerSpecification[] = [];
    this.overlayLayers.clear();
    this.overlayEntryByLayer.clear();
    this.overlayEntries = overlays.map(overlay => overlay.entry);
    overlays.forEach((overlay, index) => {
      const style = overlayStyle(overlay, index, activeTheme, options.glyphs);
      if (!style) return;
      sources[`overlay-${overlay.entry.id}`] = style.source;
      const ids = style.layers.map(layer => layer.id);
      this.overlayLayers.set(overlay.entry.id, ids);
      for (const layerID of ids) this.overlayEntryByLayer.set(layerID, overlay.entry);
      (style.contours ? contourLayers : accessLayers).push(...style.layers);
    });
    for (const id of FIELD_SOURCES) {
      sources[id] = { type: "geojson", data: this.fields.get(id) ?? featureCollection() } as SourceSpecification;
    }

    const style: StyleSpecification = {
      version: 8,
      ...(options.glyphs ? { glyphs: glyphTemplateURL(location.origin) } : {}),
      sources,
      layers: [
        { id: "ground", type: "background", paint: { "background-color": PALETTES[activeTheme].ground } },
        ...base.underlay, ...imagery, ...terrain, ...contourLayers, ...accessLayers, ...base.overlay, ...fieldLayers(), ...base.labels,
      ],
    };
    this.basemapMeta = base.meta;

    const map = new maplibregl.Map({
      container: this.container,
      style,
      attributionControl: false,
      maxPitch: 70,
      ...(view ?? { bounds: options.basemap.bounds, fitBoundsOptions: { padding: 28, maxZoom: header.maxZoom } }),
    });
    this.map = map;
    this.failedSources.clear();
    this.mapLoaded = false;
    if (options.units) this.units = options.units;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    const scale = new maplibregl.ScaleControl({ maxWidth: 108, unit: this.units });
    this.scaleControl = scale;
    map.addControl(scale, "bottom-left");
    this.attachDrawHandlers(map);
    this.syncDrawInteraction();

    map.once("load", () => {
      if (map !== this.map) return;
      this.mapLoaded = true;
      for (const [id, data] of this.fields) (map.getSource(id) as GeoJSONSource | undefined)?.setData(data as never);
      if (this.terrain3d) this.applyTerrain3D(false);
      this.emitView();
      this.events.ready();
    });
    map.on("moveend", () => {
      if (map !== this.map) return;
      if (this.terrain3d) this.syncTerrainSource();
      this.emitView();
    });
    map.on("mousemove", event => {
      if (map !== this.map) return;
      cancelAnimationFrame(this.cursorFrame);
      this.cursorFrame = requestAnimationFrame(() => this.events.cursor([wrapLng(event.lngLat.lng), event.lngLat.lat]));
    });
    map.getCanvas().addEventListener("mouseleave", () => this.events.cursor(null));
    map.on("click", event => {
      if (map !== this.map || this.drawMode || performance.now() < this.suppressClickUntil) return;
      const lngLat: LngLat = [Number(wrapLng(event.lngLat.lng).toFixed(5)), Number(event.lngLat.lat.toFixed(5))];
      this.events.click(lngLat, this.inspect(event.point, lngLat));
    });
    map.on("error", event => {
      if (map !== this.map) return;
      const message = String(event.error?.message ?? "");
      if (message.includes("/vendor/glyphs/")) return;
      const { sourceId, tile } = event as { sourceId?: string; tile?: unknown };
      if (sourceId && !tile && isConnectionFailure(message)) this.failedSources.add(sourceId);
      this.events.error(message || "Could not render the map.");
    });
  }

  get mounted(): boolean {
    return this.map !== null;
  }

  // PMTiles caches rejected header and directory reads, so tiles that failed
  // while the appliance was unreachable never load again without a new reader.
  reloadTiles() {
    const map = this.map;
    if (!map || !window.pmtiles) return;
    maplibregl.addProtocol("pmtiles", new window.pmtiles.Protocol().tile);
    const failed = this.failedSources;
    this.failedSources = new Set();
    for (const [id, source] of Object.entries(map.getStyle().sources)) {
      // A source that failed before its first tile has nothing to refresh.
      if (failed.has(id)) {
        if (source.type === "geojson") (map.getSource(id) as GeoJSONSource | undefined)?.setData(source.data as never);
        else if ("url" in source && source.url) (map.getSource(id) as VectorTileSource | undefined)?.setUrl(source.url);
        continue;
      }
      if (source.type === "vector" || source.type === "raster" || source.type === "raster-dem") map.refreshTiles(id);
    }
  }

  private attachDrawHandlers(map: MapLibreMap) {
    const canvas = map.getCanvas();
    let dragStart: LngLat | null = null;

    const pointFromEvent = (event: MouseEvent | PointerEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [event.clientX - rect.left, event.clientY - rect.top];
    };

    const onDown = (event: PointerEvent) => {
      if (!this.drawMode || event.button !== 0 || map !== this.map) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = map.unproject(pointFromEvent(event));
      dragStart = [origin.lng, origin.lat];
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic test events may omit an active pointer ID.
      }
    };

    const onMove = (event: PointerEvent) => {
      if (!this.drawMode || !dragStart || map !== this.map) return;
      event.preventDefault();
      const cur = map.unproject(pointFromEvent(event));
      this.events.drawBBox(normalizeBounds(dragStart, [cur.lng, cur.lat]), false);
    };

    const onUp = (event: PointerEvent) => {
      if (!dragStart || map !== this.map) return;
      const start = dragStart;
      dragStart = null;
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore when pointer was not captured.
      }
      const cur = map.unproject(pointFromEvent(event));
      const bounds = normalizeBounds(start, [cur.lng, cur.lat]);
      this.suppressClickUntil = performance.now() + 220;
      if (bounds[2] - bounds[0] > 0.00008 && bounds[3] - bounds[1] > 0.00008) {
        this.events.drawBBox(bounds, true);
      }
    };

    // The browser took the gesture over; its coordinates are not where the drag ended.
    const onCancel = () => {
      dragStart = null;
    };

    canvas.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    this.detachDrawListeners = () => {
      canvas.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }

  private syncDrawInteraction() {
    const map = this.map;
    if (!map) return;
    if (this.drawMode) {
      map.dragPan.disable();
      map.boxZoom.disable();
      map.doubleClickZoom.disable();
    } else {
      map.dragPan.enable();
      map.boxZoom.enable();
      map.doubleClickZoom.enable();
    }
  }

  setDrawMode(enabled: boolean) {
    this.drawMode = enabled;
    this.syncDrawInteraction();
  }

  private async resolveOverlay(entry: LibraryEntry, control: LayerControl, open: (url: string) => Reader): Promise<OverlaySource> {
    const overlay: OverlaySource = { entry, visible: control.visible, opacity: control.opacity };
    if (entry.format === "geojson") return overlay;
    const url = absolute(`/archives/${entry.id}`);
    overlay.pmtilesURL = `pmtiles://${url}`;
    try {
      const metadata = (await open(url).getMetadata()) as { vector_layers?: { id: string }[] };
      overlay.sourceLayer = metadata.vector_layers?.[0]?.id ?? entry.role ?? "default";
    } catch (error) {
      // Guessing the layer name after a dropout would hide the overlay until the
      // next mount. Fail instead, so the map mounts again once the rig answers.
      if (isConnectionFailure(String(error))) throw error;
      overlay.sourceLayer = entry.role || "default";
    }
    return overlay;
  }

  private emitView() {
    const bounds = this.currentBounds();
    if (!this.map || !bounds) return;
    const center = this.map.getCenter();
    this.events.view({
      center: [wrapLng(center.lng), center.lat],
      zoom: this.map.getZoom(),
      bounds,
    });
  }

  private inspect(point: PointLike, lngLat: LngLat): FeatureInspection | null {
    const map = this.map;
    if (!map) return null;
    const pt = Array.isArray(point) ? { x: point[0], y: point[1] } : point;
    const hitBox: [PointLike, PointLike] = [[pt.x - 6, pt.y - 6], [pt.x + 6, pt.y + 6]];

    if (map.getLayer("waypoint-point")) {
      const wpHit = map.queryRenderedFeatures(hitBox, { layers: ["waypoint-point"] })[0];
      if (wpHit) {
        return buildFeatureInspection((wpHit.properties ?? {}) as Record<string, unknown>, lngLat, { kind: "waypoint" });
      }
    }

    // Query thin line/symbol overlays (MVUM roads and 3DEP contours) with a 6px hit tolerance
    // before broad public-land fill polygons so roads/contours on top of BLM/USFS land win cleanly.
    const lineOverlayIDs: string[] = [];
    const fillOverlayIDs: string[] = [];
    for (const [layerID, entry] of this.overlayEntryByLayer) {
      if (!map.getLayer(layerID)) continue;
      if (entry.role === "mvum" || entry.role === "contours" || !layerID.endsWith("-fill")) {
        if (entry.role === "land-management") fillOverlayIDs.push(layerID);
        else lineOverlayIDs.push(layerID);
      } else {
        fillOverlayIDs.push(layerID);
      }
    }

    if (lineOverlayIDs.length) {
      const hit = map.queryRenderedFeatures(hitBox, { layers: lineOverlayIDs })[0];
      if (hit) {
        const entry = this.overlayEntryByLayer.get(hit.layer.id);
        return buildFeatureInspection((hit.properties ?? {}) as Record<string, unknown>, lngLat, entry ? { entry } : {});
      }
    }

    const poiLayers = ["pois-label", "pois-circle", "places-label"].filter(id => map.getLayer(id));
    if (poiLayers.length) {
      const poiHit = map.queryRenderedFeatures(hitBox, { layers: poiLayers })[0];
      if (poiHit) {
        return buildFeatureInspection((poiHit.properties ?? {}) as Record<string, unknown>, lngLat, { kind: "poi" });
      }
    }

    if (fillOverlayIDs.length) {
      const fillHit = map.queryRenderedFeatures(point, { layers: fillOverlayIDs })[0];
      if (fillHit) {
        const entry = this.overlayEntryByLayer.get(fillHit.layer.id);
        return buildFeatureInspection((fillHit.properties ?? {}) as Record<string, unknown>, lngLat, entry ? { entry } : {});
      }
    }

    return null;
  }

  setField(id: FieldSourceID, data: FeatureCollection) {
    this.fields.set(id, data);
    (this.map?.getSource(id) as GeoJSONSource | undefined)?.setData(data as never);
  }

  setBasemapVisible(visible: boolean) {
    for (const { id } of this.basemapMeta) this.layout(id, "visibility", visible ? "visible" : "none");
  }

  setBasemapOpacity(opacity: number) {
    for (const meta of this.basemapMeta) {
      const property = meta.kind === "symbol" ? "text-opacity" : `${meta.kind}-opacity`;
      this.paint(meta.id, property, meta.role === "road-casing" ? 0.78 * opacity : opacity);
    }
  }

  setRaster(entry: LibraryEntry, control: LayerControl) {
    this.layout(rasterLayerID(entry), "visibility", control.visible ? "visible" : "none");
    this.paint(rasterLayerID(entry), "raster-opacity", control.opacity);
  }

  setOverlay(entry: LibraryEntry, control: LayerControl) {
    for (const id of this.overlayLayers.get(entry.id) ?? []) this.layout(id, "visibility", control.visible ? "visible" : "none");
    for (const [id, paint] of Object.entries(overlayOpacityPaint(entry, control.opacity))) {
      for (const [property, value] of Object.entries(paint)) this.paint(id, property, value);
    }
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    if (!this.map) return;
    this.paint("ground", "background-color", PALETTES[theme].ground);
    for (const meta of this.basemapMeta) {
      for (const [property, value] of Object.entries(basemapPaint(meta, theme))) this.paint(meta.id, property, value);
    }
    for (const entry of this.overlayEntries) {
      for (const [id, paint] of Object.entries(overlayThemePaint(entry, theme))) {
        for (const [property, value] of Object.entries(paint)) this.paint(id, property, value);
      }
    }
  }

  setUnits(units: Units) {
    this.units = units;
    this.scaleControl?.setUnit(units);
  }

  syncDemSources(dems: LibraryEntry[]) {
    this.dems = [...dems];
    const map = this.map;
    if (!map || !this.mapLoaded) return;
    for (const dem of this.dems) {
      const id = demSourceID(dem);
      if (!map.getSource(id)) {
        map.addSource(id, demSourceSpec(dem, location.origin));
      }
    }
    if (this.terrain3d) this.syncTerrainSource();
  }

  setTerrain3D(enabled: boolean, animate = true) {
    if (this.terrain3d === enabled && (!this.map || !this.mapLoaded)) {
      this.terrain3d = enabled;
      return;
    }
    this.terrain3d = enabled;
    this.applyTerrain3D(animate);
  }

  private currentBounds(): Bounds | null {
    if (!this.map) return null;
    const b = this.map.getBounds();
    return canonicalBounds([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
  }

  private syncTerrainSource(): boolean {
    const map = this.map;
    if (!map || !this.mapLoaded) return false;
    if (!this.terrain3d) {
      if (map.getTerrain()) map.setTerrain(null);
      return false;
    }
    const c = map.getCenter();
    const dem = selectDemForView(this.dems, this.currentBounds(), [wrapLng(c.lng), c.lat]);
    if (dem) {
      const source = demSourceID(dem);
      if (!map.getSource(source)) {
        map.addSource(source, demSourceSpec(dem, location.origin));
      }
      const current = map.getTerrain();
      if (!current || current.source !== source || current.exaggeration !== TERRAIN_3D_EXAGGERATION) {
        map.setTerrain({ source, exaggeration: TERRAIN_3D_EXAGGERATION });
      }
      return true;
    }
    if (map.getTerrain()) map.setTerrain(null);
    return false;
  }

  private applyTerrain3D(animate: boolean) {
    const map = this.map;
    if (!map || !this.mapLoaded) return;
    const hasDem = this.syncTerrainSource();
    const targetPitch = this.terrain3d ? (hasDem ? TERRAIN_3D_PITCH : TERRAIN_3D_FALLBACK_PITCH) : 0;
    if (Math.abs(map.getPitch() - targetPitch) < 0.25) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (animate && !reducedMotion) {
      map.easeTo({ pitch: targetPitch, duration: 340 });
    } else {
      map.jumpTo({ pitch: targetPitch });
    }
  }

  fitBounds(bounds: Bounds, maxZoom = 14, padding = 48) {
    this.map?.fitBounds(bounds, { padding, maxZoom, duration: 0 });
  }

  flyToBounds(bounds: Bounds, maxZoom = 13.5, padding = 36) {
    this.map?.fitBounds(bounds, { padding, maxZoom, duration: 320 });
  }

  jumpTo(center: LngLat, minZoom = 13) {
    const map = this.map;
    if (map) map.jumpTo({ center, zoom: Math.max(map.getZoom(), minZoom) });
  }

  resize() {
    this.map?.resize();
  }

  remove() {
    cancelAnimationFrame(this.cursorFrame);
    this.detachDrawListeners?.();
    this.detachDrawListeners = null;
    this.scaleControl = null;
    this.mapLoaded = false;
    this.map?.remove();
    this.map = null;
  }

  destroy() {
    this.generation++; // Abandons a mount still reading its archive.
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.remove();
  }

  private layout(id: string, property: string, value: unknown) {
    if (this.map?.getLayer(id)) this.map.setLayoutProperty(id, property as never, value as never);
  }

  private paint(id: string, property: string, value: unknown) {
    if (this.map?.getLayer(id)) this.map.setPaintProperty(id, property as never, value as never);
  }
}
