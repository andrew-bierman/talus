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

// Injected by build.ts (see shell.ts). A new build therefore changes this file,
// which is what makes browsers install it and drop the previous shell.
declare const TALUS_SHELL_BUILD: { version: string; assets: string; chunks: string[] };

const SHELL_CACHE = `talus-shell-${TALUS_SHELL_BUILD.version}`;
// Glyph ranges are fetched as the map needs them, so they outlive shell updates.
const GLYPH_CACHE = `talus-glyphs-${TALUS_SHELL_BUILD.assets}`;

const PRECACHE_ASSETS: readonly string[] = [
  "/",
  "/app.js",
  "/style.css",
  "/manifest.webmanifest",
  "/talus.svg",
  "/vendor/maplibre-gl.mjs",
  "/vendor/maplibre-gl-worker.mjs",
  "/vendor/maplibre-gl.css",
  "/vendor/pmtiles.js",
  ...TALUS_SHELL_BUILD.chunks,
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

// Out of Wi-Fi range the rig drops packets instead of refusing them, so a fetch
// hangs far longer than anyone waits for a page whose shell is already cached.
const NETWORK_PATIENCE_MS = 4_000;
const UNREACHABLE_COOLDOWN_MS = 15_000;
let skipNetworkUntil = 0;

function shouldBypass(pathname: string): boolean {
  if (BYPASS_EXACT.has(pathname)) return true;
  for (const prefix of BYPASS_PREFIXES) {
    if (pathname.startsWith(prefix)) return true;
  }
  return false;
}

// Content under these paths never changes for a given URL and cache name.
function immutableCacheName(pathname: string): string | null {
  if (pathname.startsWith("/chunks/")) return SHELL_CACHE;
  if (pathname.startsWith("/vendor/glyphs/")) return GLYPH_CACHE;
  return null;
}

async function precache(): Promise<void> {
  const cache = await sw.caches.open(SHELL_CACHE);
  // All or nothing: a partial install must not replace a complete older shell.
  await Promise.all(
    PRECACHE_ASSETS.map(async asset => {
      const url = new URL(asset, sw.location.origin).href;
      const response = await fetch(new Request(url, { cache: "reload" }));
      if (!response.ok) throw new Error(`Precache of ${asset} failed with HTTP ${response.status}`);
      await cache.put(url, response);
    }),
  );
}

sw.addEventListener("install", (event: ExtendableEvent) => {
  event.waitUntil(precache().then(() => sw.skipWaiting()));
});

sw.addEventListener("activate", (event: ExtendableEvent) => {
  event.waitUntil(
    sw.caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== SHELL_CACHE && key !== GLYPH_CACHE)
            .map(staleKey => sw.caches.delete(staleKey)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

// Fetches and stores a copy on the side: a full disk must not fail the response.
function fetchAndStore(event: FetchEvent, cacheName: string): Promise<Response> {
  const network = fetch(event.request).then(fresh => ({
    fresh,
    copy: fresh.status === 200 ? fresh.clone() : null,
  }));
  event.waitUntil(
    network
      .then(async ({ copy }) => {
        if (copy) await (await sw.caches.open(cacheName)).put(event.request, copy);
      })
      .catch(() => {}),
  );
  return network.then(({ fresh }) => fresh);
}

async function cacheFirst(event: FetchEvent, cacheName: string): Promise<Response> {
  const cache = await sw.caches.open(cacheName);
  return (await cache.match(event.request)) ?? fetchAndStore(event, cacheName);
}

async function cachedShell(request: Request): Promise<Response | undefined> {
  const cache = await sw.caches.open(SHELL_CACHE);
  return (await cache.match(request)) ?? (request.mode === "navigate" ? cache.match("/") : undefined);
}

// Only an install may write shell files. Storing a newer page or script here
// would mix two builds, and the older one would no longer start offline.
function isShellFile(request: Request): boolean {
  return request.mode === "navigate" || PRECACHE_ASSETS.includes(new URL(request.url).pathname);
}

async function networkFirst(event: FetchEvent): Promise<Response> {
  const network = isShellFile(event.request) ? fetch(event.request) : fetchAndStore(event, SHELL_CACHE);
  network.then(
    () => {
      skipNetworkUntil = 0;
    },
    () => {},
  );
  const cached = await cachedShell(event.request);
  if (!cached) return network;
  if (Date.now() < skipNetworkUntil) return cached;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      skipNetworkUntil = Date.now() + UNREACHABLE_COOLDOWN_MS;
      resolve(null);
    }, NETWORK_PATIENCE_MS);
  });
  try {
    const fresh = await Promise.race([network, patience]);
    return fresh && fresh.status < 500 ? fresh : cached;
  } catch {
    return cached;
  } finally {
    clearTimeout(timer);
  }
}

sw.addEventListener("fetch", (event: FetchEvent) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;

  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (shouldBypass(url.pathname)) return;

  const immutable = immutableCacheName(url.pathname);
  event.respondWith(immutable ? cacheFirst(event, immutable) : networkFirst(event));
});
