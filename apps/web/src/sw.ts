// Talus Offline Field Explorer Service Worker (100% local, zero external requests).
export {};

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

interface ServiceWorkerClients {
  claim(): Promise<void>;
}

interface ServiceWorkerGlobalScope extends EventTarget {
  readonly location: Location;
  readonly caches: CacheStorage;
  readonly clients: ServiceWorkerClients;
  skipWaiting(): Promise<void>;
  addEventListener(
    type: "install" | "activate",
    listener: (event: ExtendableEvent) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: "fetch",
    listener: (event: FetchEvent) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

const sw = self as unknown as ServiceWorkerGlobalScope;

const SHELL_CACHE = "talus-shell-v0.1.0";

const PRECACHE_ASSETS: readonly string[] = [
  "/",
  "/index.html",
  "/app.js",
  "/style.css",
  "/manifest.webmanifest",
  "/talus.svg",
  "/vendor/maplibre-gl.mjs",
  "/vendor/maplibre-gl-worker.mjs",
  "/vendor/maplibre-gl.css",
  "/vendor/pmtiles.js",
];

const BYPASS_PREFIXES: readonly string[] = [
  "/api/",
  "/archives/",
  "/tiles/",
  "/packs/",
  "/trip-pack/",
];

const BYPASS_EXACT: ReadonlySet<string> = new Set([
  "/api",
  "/health",
  "/docs",
  "/openapi.json",
  "/sw.js",
]);

function shouldBypass(pathname: string): boolean {
  if (BYPASS_EXACT.has(pathname)) return true;
  for (const prefix of BYPASS_PREFIXES) {
    if (pathname.startsWith(prefix)) return true;
  }
  return false;
}

function isImmutableRuntimeAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/chunks/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/vendor/")
  );
}

sw.addEventListener("install", (event: ExtendableEvent) => {
  event.waitUntil(
    sw.caches
      .open(SHELL_CACHE)
      .then(cache => Promise.allSettled(PRECACHE_ASSETS.map(asset => cache.add(asset))))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener("activate", (event: ExtendableEvent) => {
  event.waitUntil(
    sw.caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== SHELL_CACHE)
            .map(staleKey => sw.caches.delete(staleKey)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener("fetch", (event: FetchEvent) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;

  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (shouldBypass(url.pathname)) return;

  if (isImmutableRuntimeAsset(url.pathname)) {
    event.respondWith(
      sw.caches.open(SHELL_CACHE).then(async cache => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const fresh = await fetch(request);
        if (fresh.status === 200) {
          await cache.put(request, fresh.clone());
        }
        return fresh;
      }),
    );
    return;
  }

  event.respondWith(
    sw.caches.open(SHELL_CACHE).then(async cache => {
      try {
        const fresh = await fetch(request);
        if (fresh.status === 200) {
          await cache.put(request, fresh.clone());
        }
        return fresh;
      } catch (err: unknown) {
        const cached = await cache.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const fallback = (await cache.match("/")) ?? (await cache.match("/index.html"));
          if (fallback) return fallback;
        }
        throw err;
      }
    }),
  );
});
