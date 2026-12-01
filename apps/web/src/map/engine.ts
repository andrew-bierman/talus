import * as maplibregl from "/vendor/maplibre-gl.mjs";
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, PointLike, SourceSpecification, StyleSpecification } from "maplibre-gl";
import type { Bounds, LibraryEntry, LngLat } from "../lib/api";
import {
  basemapLayers, basemapPaint, fieldLayers, FIELD_SOURCES, glyphTemplateURL, overlayOpacityPaint, overlayStyle, overlayThemePaint,
  PALETTES, rasterLayerID, type BasemapLayerMeta, type BasemapStyle, type FieldSourceID, type Glyphs, type OverlaySource, type Theme,
} from "../lib/cartography";
import { featureCollection, type FeatureCollection } from "../lib/geo";

export interface LayerControl {
  visible: boolean;
  opacity: number;
}

export interface MountOptions {
  basemap: LibraryEntry;
  basemapControl: LayerControl;
  rasters: { entry: LibraryEntry; control: LayerControl }[];
  overlays: { entry: LibraryEntry; control: LayerControl }[];
  theme: Theme;
  glyphs: Glyphs | null;
}

export interface ViewState {
  center: LngLat;
  zoom: number;
  bounds: Bounds;
}

export interface Inspection {
  title: string;
  rows: [string, string][];
}

export interface EngineEvents {
  ready(): void;
  error(message: string): void;
  view(state: ViewState): void;
  cursor(lngLat: LngLat | null): void;
  click(lngLat: LngLat, inspection: Inspection | null): void;
}

const RASTER_TILE_TYPES = new Set([2, 3, 4, 5]); // PNG, JPEG, WebP, AVIF
const absolute = (path: string) => new URL(path, location.href).href;

export class MapEngine {
  private map: MapLibreMap | null = null;
  private generation = 0;
  private fields = new Map<FieldSourceID, FeatureCollection>();
  private basemapMeta: BasemapLayerMeta[] = [];
  private overlayLayers = new Map<string, string[]>();
  private overlayEntries: LibraryEntry[] = [];
  private cursorFrame = 0;
  private resizeObserver: ResizeObserver | null = null;
  private static protocolRegistered = false;

  constructor(private readonly container: HTMLElement, private readonly events: EngineEvents) {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.map?.resize());
      this.resizeObserver.observe(this.container);
    }
  }

  async mount(options: MountOptions): Promise<void> {
    const generation = ++this.generation;
    const pm = window.pmtiles;
    if (!pm) throw new Error("Local mapping assets are missing. Run bun run assets.");
    if (!MapEngine.protocolRegistered) {
      maplibregl.addProtocol("pmtiles", new pm.Protocol().tile);
      MapEngine.protocolRegistered = true;
    }
    this.remove();

    const archiveURL = absolute(`/archives/${options.basemap.id}`);
    const archive = new pm.PMTiles(archiveURL);
    const header = await archive.getHeader();
    const vector = header.tileType === pm.TileType.Mvt;
    if (!vector && !RASTER_TILE_TYPES.has(header.tileType)) throw new Error("This tile encoding has no preview.");

    const { visible, opacity } = options.basemapControl;
    let base: BasemapStyle;
    if (vector) {
      const metadata = (await archive.getMetadata()) as { vector_layers?: { id: string }[] };
      base = basemapLayers((metadata.vector_layers ?? []).map(layer => layer.id), options.theme, visible, opacity, options.glyphs);
      if (base.underlay.length + base.overlay.length === 0) throw new Error("This vector archive has no layer metadata.");
    } else {
      base = {
        underlay: [{ id: "imagery", type: "raster", source: "archive", layout: { visibility: visible ? "visible" : "none" }, paint: { "raster-opacity": opacity } }],
        overlay: [],
        labels: [],
        meta: [{ id: "imagery", name: "imagery", kind: "raster" }],
      };
    }
    const overlays = await Promise.all(options.overlays.map(({ entry, control }) => this.resolveOverlay(entry, control)));
    if (generation !== this.generation) return;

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
    const contourLayers: LayerSpecification[] = [];
    const accessLayers: LayerSpecification[] = [];
    this.overlayLayers.clear();
    this.overlayEntries = overlays.map(overlay => overlay.entry);
    overlays.forEach((overlay, index) => {
      const style = overlayStyle(overlay, index, options.theme, options.glyphs);
      if (!style) return;
      sources[`overlay-${overlay.entry.id}`] = style.source;
      this.overlayLayers.set(overlay.entry.id, style.layers.map(layer => layer.id));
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
        { id: "ground", type: "background", paint: { "background-color": PALETTES[options.theme].ground } },
        ...base.underlay, ...imagery, ...terrain, ...contourLayers, ...accessLayers, ...base.overlay, ...fieldLayers(), ...base.labels,
      ],
    };
    this.basemapMeta = base.meta;

    const map = new maplibregl.Map({
      container: this.container,
      style,
      attributionControl: false,
      bounds: options.basemap.bounds,
      fitBoundsOptions: { padding: 28, maxZoom: header.maxZoom },
    });
    this.map = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "bottom-right");
    map.once("load", () => {
      if (map !== this.map) return;
      // Field data set while the style was loading is replayed here.
      for (const [id, data] of this.fields) (map.getSource(id) as GeoJSONSource | undefined)?.setData(data as never);
      this.emitView();
      this.events.ready();
    });
    map.on("moveend", () => map === this.map && this.emitView());
    map.on("mousemove", event => {
      if (map !== this.map) return;
      cancelAnimationFrame(this.cursorFrame);
      this.cursorFrame = requestAnimationFrame(() => this.events.cursor([event.lngLat.lng, event.lngLat.lat]));
    });
    map.getCanvas().addEventListener("mouseleave", () => this.events.cursor(null));
    map.on("click", event => {
      if (map !== this.map) return;
      this.events.click([Number(event.lngLat.lng.toFixed(5)), Number(event.lngLat.lat.toFixed(5))], this.inspect(event.point));
    });
    map.on("error", event => {
      if (map !== this.map) return;
      const message = String(event.error?.message ?? "");
      // Glyph ranges outside the bundled Latin set are optional.
      if (message.includes("/vendor/glyphs/")) return;
      this.events.error(message || "Could not render the map.");
    });
  }

  private async resolveOverlay(entry: LibraryEntry, control: LayerControl): Promise<OverlaySource> {
    const overlay: OverlaySource = { entry, visible: control.visible, opacity: control.opacity };
    const pm = window.pmtiles;
    if (entry.format === "geojson" || !pm) return overlay;
    const url = absolute(`/archives/${entry.id}`);
    overlay.pmtilesURL = `pmtiles://${url}`;
    try {
      const metadata = (await new pm.PMTiles(url).getMetadata()) as { vector_layers?: { id: string }[] };
      overlay.sourceLayer = metadata.vector_layers?.[0]?.id ?? entry.role ?? "default";
    } catch {
      overlay.sourceLayer = entry.role || "default";
    }
    return overlay;
  }

  private emitView() {
    if (!this.map) return;
    const center = this.map.getCenter();
    const b = this.map.getBounds();
    this.events.view({
      center: [center.lng, center.lat],
      zoom: this.map.getZoom(),
      bounds: [Math.max(-180, b.getWest()), Math.max(-90, b.getSouth()), Math.min(180, b.getEast()), Math.min(90, b.getNorth())],
    });
  }

  private inspect(point: PointLike): Inspection | null {
    const map = this.map;
    if (!map) return null;
    if (map.getLayer("waypoint-point")) {
      const hit = map.queryRenderedFeatures(point, { layers: ["waypoint-point"] })[0];
      if (hit) {
        const p = hit.properties ?? {};
        return { title: String(p.name ?? "Waypoint"), rows: [["Coordinates", String(p.coords ?? "")], ["Notes", String(p.notes || "Saved waypoint")]] };
      }
    }
    const layers = [...this.overlayLayers.values()].flat().filter(id => map.getLayer(id));
    if (!layers.length) return null;
    const hit = map.queryRenderedFeatures(point, { layers })[0];
    if (!hit) return null;
    const p = (hit.properties ?? {}) as Record<string, unknown>;
    const pick = (...keys: string[]) => keys.map(key => p[key]).find(value => value !== undefined && value !== null && value !== "");
    const rows: [string, unknown][] = [
      ["Route ID", pick("id", "ID", "field_id")],
      ["Designation", pick("mvum_symbol_name")],
      ["Season", pick("highclearancevehicle_datesopen", "passengervehicle_datesopen", "seasonal", "SEASONAL")],
      ["Maintenance", pick("operationalmaintlevel")],
      ["District", pick("districtname", "forestname")],
      ["Manager", pick("adm_manage", "ADMIN_UNIT_NAME", "LAND_MNGR", "adm_code")],
      ["Elevation", pick("label", "ele", "elev_m", "ELEV", "elevation")],
    ];
    return {
      title: String(pick("name", "mvum_symbol_name", "ADMIN_UNIT_NAME", "adm_manage", "adm_code") ?? "Map feature"),
      rows: rows.filter(([, value]) => value !== undefined).map(([label, value]) => [label, String(value)]),
    };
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

  fitBounds(bounds: Bounds, maxZoom = 14, padding = 48) {
    this.map?.fitBounds(bounds, { padding, maxZoom, duration: 0 });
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
    this.map?.remove();
    this.map = null;
  }

  destroy() {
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
