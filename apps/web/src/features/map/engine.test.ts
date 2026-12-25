import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Bounds, LibraryEntry, LngLat } from "@/lib/api";
import type { EngineEvents, MountOptions, ViewState } from "./engine";

type Listener = (event: never) => void;

class FakeCanvas extends EventTarget {
  getBoundingClientRect = () => ({ left: 0, top: 0 });
  setPointerCapture() {}
  releasePointerCapture() {}
}

class FakeMap {
  static created: FakeMap[] = [];
  readonly canvas = new FakeCanvas();
  readonly listeners = new Map<string, Listener>();
  readonly refreshed: string[] = [];
  readonly dragPan = { enable() {}, disable() {} };
  readonly boxZoom = this.dragPan;
  readonly doubleClickZoom = this.dragPan;
  constructor(readonly options: { style: { sources: Record<string, { type: string }> } }) {
    FakeMap.created.push(this);
  }
  on(type: string, listener: Listener) {
    this.listeners.set(type, listener);
  }
  once(type: string, listener: Listener) {
    this.on(type, listener);
  }
  emit(type: string, event: unknown = {}) {
    this.listeners.get(type)?.(event as never);
  }
  getCanvas = () => this.canvas;
  getStyle = () => this.options.style;
  getCenter = () => ({ lng: 528.5, lat: -45 });
  getBounds = () => ({ getWest: () => 528, getSouth: () => -46, getEast: () => 529, getNorth: () => -44 });
  getZoom = () => 10;
  getSource = () => undefined;
  getLayer = () => undefined;
  // One degree per pixel, on the world copy to the east.
  unproject = ([x, y]: [number, number]) => ({ lng: 360 + x, lat: y });
  refreshTiles = (id: string) => this.refreshed.push(id);
  addControl() {}
  remove() {}
}

let protocols = 0;
mock.module("/vendor/maplibre-gl.mjs", () => ({
  Map: FakeMap,
  NavigationControl: class {},
  ScaleControl: class {},
  addProtocol: () => protocols++,
}));
const { MapEngine } = await import("./engine");
const { isConnectionFailure } = await import("./useMapEngineController");

const headers = new Map<string, () => Promise<{ tileType: number; maxZoom: number }>>();
const scope = globalThis as unknown as Record<string, unknown>;
const saved = { window: scope.window, location: scope.location, cancelAnimationFrame: scope.cancelAnimationFrame };
const fakeWindow = Object.assign(new EventTarget(), {
  pmtiles: {
    Protocol: class {
      tile = () => {};
    },
    TileType: { Mvt: 1 },
    PMTiles: class {
      constructor(readonly url: string) {}
      getHeader = () => headers.get(this.url.split("/").pop()!)!();
    },
  },
});
scope.window = fakeWindow;
scope.cancelAnimationFrame = () => {};
scope.location = new URL("http://rig.local/");
afterAll(() => {
  Object.assign(scope, saved);
  mock.restore();
});

const png = async () => ({ tileType: 2, maxZoom: 12 });
const options = (id: string) =>
  ({
    basemap: { id, bounds: [168, -46, 170, -44] } as LibraryEntry,
    basemapControl: { visible: true, opacity: 1 },
    rasters: [], overlays: [], theme: "day", glyphs: null,
  }) as MountOptions;

const seen = { views: [] as ViewState[], clicks: [] as LngLat[], boxes: [] as [Bounds, boolean][] };
const newEngine = () =>
  new MapEngine({} as HTMLElement, {
    ready() {}, error() {}, cursor() {},
    view: state => seen.views.push(state),
    click: lngLat => seen.clicks.push(lngLat),
    drawBBox: (bounds, complete) => seen.boxes.push([bounds, complete]),
  } satisfies EngineEvents);

beforeEach(() => {
  FakeMap.created = [];
  Object.assign(seen, { views: [], clicks: [], boxes: [] });
  headers.clear();
});

const pointer = (type: string, x: number, y: number) =>
  Object.assign(new Event(type, { cancelable: true }), { button: 0, clientX: x, clientY: y, pointerId: 1 });

describe("map engine", () => {
  test("a slow failure of an abandoned region stays silent, the current one reports", async () => {
    let failFirst = (_error: Error) => {};
    headers.set("slow", () => new Promise((_, reject) => { failFirst = reject; }));
    headers.set("current", png);
    headers.set("broken", async () => { throw new Error("Bad response code: 404"); });
    const engine = newEngine();
    const abandoned = engine.mount(options("slow"));
    await engine.mount(options("current"));
    failFirst(new Error("Failed to fetch"));
    expect(await abandoned).toBeUndefined();
    await expect(engine.mount(options("broken"))).rejects.toThrow("404");
  });

  test("destroying the engine abandons a mount in progress", async () => {
    let finish = (_header: { tileType: number; maxZoom: number }) => {};
    headers.set("slow", () => new Promise(resolve => { finish = resolve; }));
    const engine = newEngine();
    const mounting = engine.mount(options("slow"));
    engine.destroy();
    finish({ tileType: 2, maxZoom: 12 });
    await mounting;
    expect(FakeMap.created).toHaveLength(0);
  });

  test("reports canonical coordinates after panning across the antimeridian", async () => {
    headers.set("nz", png);
    await newEngine().mount(options("nz"));
    const map = FakeMap.created[0]!;
    map.emit("moveend");
    map.emit("click", { point: { x: 0, y: 0 }, lngLat: { lng: 528.5, lat: -45 } });
    expect(seen.views[0]).toEqual({ center: [168.5, -45], zoom: 10, bounds: [168, -46, 169, -44] });
    expect(seen.clicks[0]).toEqual([168.5, -45]);
  });

  test("a drag the browser cancels does not become a box", async () => {
    headers.set("nz", png);
    const engine = newEngine();
    await engine.mount(options("nz"));
    engine.setDrawMode(true);
    const { canvas } = FakeMap.created[0]!;
    canvas.dispatchEvent(pointer("pointerdown", 20, 20));
    fakeWindow.dispatchEvent(pointer("pointercancel", 0, 0));
    expect(seen.boxes).toEqual([]);

    canvas.dispatchEvent(pointer("pointerdown", 20, 20));
    fakeWindow.dispatchEvent(pointer("pointerup", 30, 30));
    expect(seen.boxes).toEqual([[[20, 20, 30, 30], true]]);
  });

  test("reloads archive tiles through a fresh reader after a dropout", async () => {
    headers.set("nz", png);
    const engine = newEngine();
    expect(engine.mounted).toBe(false);
    await engine.mount(options("nz"));
    const before = protocols;
    engine.reloadTiles();
    expect(protocols).toBe(before + 1);
    expect(FakeMap.created[0]!.refreshed).toEqual(["archive"]);
  });

  test("tells a dropped connection from a broken archive", () => {
    expect(isConnectionFailure("Failed to fetch")).toBe(true);
    expect(isConnectionFailure("NetworkError when attempting to fetch resource.")).toBe(true);
    expect(isConnectionFailure("Bad response code: 404")).toBe(false);
  });
});
