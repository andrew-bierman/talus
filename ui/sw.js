// Talus Offline Field Explorer Service Worker (100% local, zero external requests).
const SHELL_CACHE = "talus-shell-v0.1.0";

const PRECACHE_ASSETS = [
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

const BYPASS_PREFIXES = [
  "/api/",
  "/archives/",
  "/tiles/",
  "/packs/",
  "/trip-pack/",
];

const BYPASS_EXACT = new Set([
  "/api",
  "/health",
  "/docs",
  "/openapi.json",
  "/sw.js",
]);

function shouldBypass(pathname) {
  if (BYPASS_EXACT.has(pathname)) return true;
  for (let i = 0; i < BYPASS_PREFIXES.length; i++) {
    if (pathname.startsWith(BYPASS_PREFIXES[i])) return true;
  }
  return false;
}

function isImmutableRuntimeAsset(pathname) {
  return (
    pathname.startsWith("/chunks/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/vendor/")
  );
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(cache => Promise.allSettled(PRECACHE_ASSETS.map(asset => cache.add(asset))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== SHELL_CACHE)
            .map(staleKey => caches.delete(staleKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (shouldBypass(url.pathname)) return;

  if (isImmutableRuntimeAsset(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async cache => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const fresh = await fetch(request);
        if (fresh && fresh.status === 200) {
          cache.put(request, fresh.clone());
        }
        return fresh;
      }),
    );
    return;
  }

  event.respondWith(
    caches.open(SHELL_CACHE).then(async cache => {
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.status === 200) {
          cache.put(request, fresh.clone());
        }
        return fresh;
      } catch (err) {
        const cached = await cache.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const fallback = (await cache.match("/")) || (await cache.match("/index.html"));
          if (fallback) return fallback;
        }
        throw err;
      }
    }),
  );
});
