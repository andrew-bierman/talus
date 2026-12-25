import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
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
  readonly reloaded: [string, unknown][] = [];
  getSource = (id: string) => ({
    setUrl: (url: string) => this.reloaded.push([id, url]),
    setData: (data: unknown) => this.reloaded.push([id, data]),
  });
  getLayer = () => undefined;
  // One degree per pixel, on the world copy to the east.
  unproject = ([x, y]: [number, number]) => ({ lng: 360 + x, lat: y });
  refreshTiles = (id: string) => this.refreshed.push(id);
  addControl() {}
  remove() {}
}

type TileLoader = (request: { type: string; url: string }, abort: AbortController) => Promise<{ data: unknown }>;
const protocols: TileLoader[] = [];
mock.module("/vendor/maplibre-gl.mjs", () => ({
  Map: FakeMap,
  NavigationControl: class {},
  ScaleControl: class {},
  addProtocol: (_scheme: string, load: TileLoader) => protocols.push(load),
}));
const { isConnectionFailure, MapEngine } = await import("./engine");

const headers = new Map<string, () => Promise<{ tileType: number; maxZoom: number }>>();
const scope = globalThis as unknown as Record<string, unknown>;
const saved = { window: scope.window, location: scope.location, cancelAnimationFrame: scope.cancelAnimationFrame };
const fakeWindow = Object.assign(new EventTarget(), {
  pmtiles: {
    Protocol: class {
      tile = () => {};
      add() {}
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
    const before = protocols.length;
    engine.reloadTiles();
    expect(protocols).toHaveLength(before + 1);
    expect(FakeMap.created[0]!.refreshed).toEqual(["archive"]);
  });

  test("loads sources again that failed before their first tile", async () => {
    headers.set("nz", png);
    const raster = { id: "hillshade", role: "terrain" } as LibraryEntry;
    const land = { id: "blm", role: "land-management", format: "geojson" } as LibraryEntry;
    const control = { visible: true, opacity: 1 };
    const engine = newEngine();
    await engine.mount({ ...options("nz"), rasters: [{ entry: raster, control }], overlays: [{ entry: land, control }] });
    const map = FakeMap.created[0]!;
    map.emit("error", { error: new Error("Bad response code: 502"), sourceId: "raster-hillshade" });
    map.emit("error", { error: new Error("AJAXError: Failed to fetch (0): x"), sourceId: "overlay-blm" });
    map.emit("error", { error: new Error("Failed to fetch"), sourceId: "archive", tile: {} });

    engine.reloadTiles();
    expect(map.refreshed).toEqual(["archive"]);
    expect(map.reloaded.map(([id, from]) => [id, String(from)])).toEqual([
      ["raster-hillshade", "pmtiles://http://rig.local/archives/hillshade"],
      ["overlay-blm", expect.stringContaining("/archives/blm")],
    ]);
    // Once is enough: the next dropout only refreshes tiles unless a source fails again.
    engine.reloadTiles();
    expect(map.reloaded).toHaveLength(2);
  });

  describe("with real archive readers", () => {
    const fakes = fakeWindow.pmtiles;
    const realFetch = globalThis.fetch;
    let requests: string[] = [];
    let answer: (id: string) => Uint8Array | Response | Promise<Uint8Array | Response>;
    const headerReads = () => requests.filter(request => request.endsWith(" bytes=0-16383")).toSorted();

    beforeEach(async () => {
      (fakeWindow as { pmtiles: unknown }).pmtiles = await import("pmtiles");
      requests = [];
      answer = id => archive(id === "blm" ? "land" : "roads");
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const id = String(input instanceof Request ? input.url : input).split("/").pop()!;
        const range = new Headers(init?.headers).get("range") ?? "";
        requests.push(`${id} ${range}`);
        const body = await answer(id);
        if (body instanceof Response) return body;
        const [from, to] = range.replace("bytes=", "").split("-").map(Number) as [number, number];
        const part = body.slice(from, to + 1);
        return new Response(part, { status: 206, headers: { ETag: `"${id}"`, "Content-Length": String(part.length) } });
      }) as typeof fetch;
    });
    afterEach(() => {
      fakeWindow.pmtiles = fakes;
      globalThis.fetch = realFetch;
    });

    // The smallest valid vector archive: header, empty directory, metadata.
    const archive = (layer: string) => {
      const metadata = new TextEncoder().encode(JSON.stringify({ vector_layers: [{ id: layer, fields: {} }] }));
      const bytes = new Uint8Array(128 + metadata.length);
      const view = new DataView(bytes.buffer);
      bytes.set(new TextEncoder().encode("PMTiles"));
      bytes[7] = 3;
      [127, 1, 128, metadata.length, 128 + metadata.length, 0, 128 + metadata.length, 0].forEach((value, index) =>
        view.setBigUint64(8 + index * 8, BigInt(value), true));
      bytes[97] = bytes[98] = bytes[99] = 1;
      bytes[101] = 12;
      bytes.set(metadata, 128);
      return bytes;
    };
    const withOverlay = () => {
      const base = options("base");
      const entry = { ...base.basemap, id: "blm", role: "land-management" } as LibraryEntry;
      return { ...base, overlays: [{ entry, control: { visible: true, opacity: 1 } }] };
    };
    const tileJSON = (id: string) =>
      protocols.at(-1)!({ type: "json", url: `pmtiles://http://rig.local/archives/${id}` }, new AbortController());

    test("overlay reads do not wait for the basemap, and the map reuses both readers", async () => {
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      const respond = answer;
      answer = async id => {
        if (id === "base") await held;
        return respond(id);
      };
      const mounting = newEngine().mount(withOverlay());
      await Bun.sleep(5);
      const each = ["base bytes=0-16383", "blm bytes=0-16383"];
      expect(headerReads()).toEqual(each);
      release();
      await mounting;
      await tileJSON("base");
      await tileJSON("blm");
      expect(headerReads()).toEqual(each);
    });

    test("an archive that failed under one mount is read again under the next", async () => {
      const respond = answer;
      answer = id => (id === "aerial" ? new Response("", { status: 404 }) : respond(id));
      const engine = newEngine();
      await engine.mount(options("base"));
      await expect(tileJSON("aerial")).rejects.toThrow("404");
      answer = respond;
      await engine.mount(options("base"));
      expect((await tileJSON("aerial")).data).toBeTruthy();
    });

    test("a dropout while reading an overlay fails the mount instead of hiding the overlay", async () => {
      const respond = answer;
      answer = id => {
        if (id === "blm") throw new TypeError("Failed to fetch");
        return respond(id);
      };
      const engine = newEngine();
      await expect(engine.mount(withOverlay())).rejects.toThrow("Failed to fetch");
      expect(engine.mounted).toBe(false);
      answer = respond;
      await engine.mount(withOverlay());
      const { layers } = FakeMap.created[0]!.options.style as unknown as { layers: { source?: string; "source-layer"?: string }[] };
      expect(new Set(layers.filter(layer => layer.source === "overlay-blm").map(layer => layer["source-layer"]))).toEqual(new Set(["land"]));
    });
  });

  test("tells a dropped connection from a broken archive", () => {
    expect(isConnectionFailure("Failed to fetch")).toBe(true);
    expect(isConnectionFailure("NetworkError when attempting to fetch resource.")).toBe(true);
    expect(isConnectionFailure("Bad response code: 502")).toBe(true);
    expect(isConnectionFailure("AJAXError: Gateway Timeout (504): http://rig.local/archives/a")).toBe(true);
    expect(isConnectionFailure("Bad response code: 404")).toBe(false);
    expect(isConnectionFailure("AJAXError: Not Found (404): http://rig.local/archives/502")).toBe(false);
  });
});
