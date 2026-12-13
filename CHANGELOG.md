# Changelog

All notable changes to Talus are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Reorganized the Go server package under `internal/server/` (leaving a minimal root `main.go` embed entrypoint), grouped `apps/web/src/features/` by domain (`map`, `trips`, `library`, `rig`), and moved integration tests to `tests/integration/`.

## [0.1.0] - 2026-12-12

Initial public release of Talus, a self-hosted offline map server and portable trip-pack tool.

### Added

- **Single-binary Go server and CLI (`talus`)**:
  - Content-addressed `library/<sha256>/` storage for PMTiles v3 (`mvt`, `png`, `jpeg`, `webp`, `avif`) and RFC 7946 WGS84 GeoJSON overlays, published atomically via `rename(2)` and served with `ETag` and HTTP `206 Partial Content` byte ranges.
  - Typed Huma v2 OpenAPI 3.1 API (`/openapi.json`, `/docs`, `talus openapi`) covering `/health`, `/api/library`, `/api/capabilities`, `/api/search`, `/api/route` (Valhalla proxy with `overland_4x4` costing), `/api/packs`, `/api/collections`, `/api/catalog`, and `/api/discovery` (optional RFC 6762/6763 `talus.local` mDNS plus LAN IP fallback).
  - Token-gated `/api/operator/*` routes (`TALUS_OPERATOR_TOKEN`) for region acquisition, collection activation and rollback, live job logs, job cancel and retry, and archive or pack deletion (`409 Conflict` when an archive is in use by the active collection).
- **Global region preparation and offline 3D terrain (`scripts/prepare-region.sh`)**:
  - Builds regional libraries, collections, and trip packs for 7 built-in presets (Leadville, San Juans, Moab, Colorado, Utah, Olympic Peninsula, Queenstown) or any custom WGS84 bounding box across all four hemispheres.
  - Generates multidirectional hillshade, 20 m contours, and `z9-z11` Terrarium RGB 3D elevation archives (`elevation-dem.pmtiles`, `role: "elevation-dem"`) from USGS 3DEP inside the US and AWS Mapzen Terrarium worldwide, alongside USGS aerial orthoimagery, BLM Surface Management polygons, USFS MVUM designations, Protomaps OSM basemaps, and Overpass POI indexes.
- **Embedded offline web PWA (`apps/web/`, `ui/`)**:
  - React 19, TypeScript, Tailwind CSS v4, TanStack Query, Jotai, and MapLibre GL JS browser UI with offline `Noto Sans` SDF glyphs and zero external network requests.
  - Daylight and Night Cabin themes, MapLibre `raster-dem` 3D terrain toggle (`#terrain-3d-toggle`), region switcher, layer and feature inspector controls, interactive bounding-box pack slicer, offline ISO 18004 SVG QR pairing modal, multi-hemisphere SVG coverage mini-maps, and GPX 1.1 import and export.
  - Installable `/manifest.webmanifest` and `/sw.js` service worker that caches static UI assets while bypassing `/api/*`, `/tiles/*`, `/packs/*`, and `/trip-pack/*` streams.
- **Portable trip packs, collections, field notes, and signing**:
  - `talus pack` (`build`, `slice`, `fetch`, `verify`, `sign`, `find`) for bounding-box or buffered GPX corridor slicing with SQLite FTS5 prefix and R-Tree spatial `search.sqlite` indexes and resumable `.partial` HTTP `Range` transfers.
  - `talus collection` (`list`, `inspect`, `build`, `sign`, `stage`, `sync`, `activate`, `rollback`) for atomic symlink-switched dataset releases.
  - Persistent WAL `user.sqlite` store (`/api/user/*`) for waypoints, GPX tracks, PDF or Markdown manuals, and expiring trail advisories, plus offline Ed25519 signing (`talus keygen`).
- **Native Apple and Android clients (`apps/ios/`, `apps/android/`)**:
  - Swift 6.4 `TalusPackCore` package and SwiftUI app targets for iOS 18+ (`TalusIOS`) and macOS 15+ (`TalusMac`) with Bonjour `NWBrowser` discovery, MapLibre Native playback, synced OpenAPI 3.1 contracts, and Simulator screenshot automation (`apps/ios/scripts/capture-screenshots.sh`).
  - Kotlin and Jetpack Compose Android client (`apps/android/`) with MapLibre Native offline pack playback, multi-pack switching, GPS location puck, and offline GPX 1.1 track recording.
- **Verification and release tooling**:
  - 8-gate local check runner (`bun run check`), WAN-blocked headless Chromium E2E and visual QA suites (`bun run test:e2e`, `bun run qa:visual:web`), two-node disconnected field simulation (`bun run test:field-sim`), cgroup v2 memory and fault drills (`bun run drill:faults`), React Doctor check (`bun run doctor`), and multi-target SemVer bumper (`bun run bump`).
