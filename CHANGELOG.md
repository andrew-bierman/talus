# Changelog

All notable changes to Talus are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Local assistant**: opt-in `POST /api/assistant/ask` answers questions about places, GPX tracks, and field notes with Gemma 4 (`gemma4:e2b` or `gemma4:e4b`) on a loopback-only Ollama server. Set `TALUS_OLLAMA_URL` to turn it on. `GET /api/capabilities` reports it as `assistant`, and the Field & Rig view shows it only while it is ready. See [docs/assistant.md](docs/assistant.md).
- **Android, follow a line**: open a GPX file in Talus or share one to it, check what it holds, save it and follow it in either direction with every radio off. While recording, **Follow back** leads to the start. The panel shows the distance left and, off the line, the way back to it.
- **iPhone, iPad and Mac, follow a line**: the same import, following and **Follow Back to the Start** as on Android. On iPhone and iPad a recording goes on while the screen is locked or another app is open. A recording that was cut off becomes a track at the next launch.
- **App Store screenshots**: `apps/ios/scripts/app_store_screenshots.sh` captures the iPhone and iPad apps and adds device frames and captions. `bun run readme:frames` frames the README web screenshots.
- **Apple CI**: a macOS job runs the new iOS UI tests and builds the Mac app. A TestFlight workflow uploads the iOS app from a version tag once signing secrets exist and the native tests pass.
- `GET /trip-pack/manifest.json.sig` serves a signed pack's detached signature. `talus pack fetch` saves it, so `talus pack verify -pubkey` works on the fetched copy.
- The elevation profile and radio groups work from the keyboard, and failures are announced to screen readers.

### Changed

- **Web**: deleting a pin, track, advisory or manual now asks first, in the same way as packs and archives. Escape or Cancel keeps it, and the keyboard focus stays in the list.
- `talus serve` handles `SIGINT` and `SIGTERM`: it stops acquisition scripts, records their jobs as interrupted, and exits 0. After a crash, the next start marks unfinished server jobs as failed and removes their partial downloads.
- `talus serve` holds a lock on `<state>/server.lock`. Stop an older server before starting this version on the same state directory: older versions do not take the lock, so their running jobs would be marked failed.
- Signed trip-pack manifests are served byte for byte. Android derives its installed pack version from those bytes, so a signed pack appears as a new version once.
- Canceling a command-line job through the API returns `409` instead of marking a job that keeps running as canceled.
- The service worker caches each web build as one versioned set, including its code-split chunks.
- Place search ranks a match in the name above matches in the category or details, on the server, web, iOS and Android.
- `POST /api/route` answers `503` when Valhalla times out or is rate limited, and `422` with the reason when a route is too long for the profile or no route exists.
- The Library and Rig pages no longer read every archive on each check. Archives are hashed again after a restart or when a file changes. Installing and `verify` still hash every byte.
- Saved waypoints, tracks and advisories are flushed to disk on every save, so a power cut cannot lose one that was confirmed.
- `talus import`, `verify`, `serve` and `pack build` use `TALUS_DATA` as the default library, as `talus collection` already did.
- `talus import` adds to the active collection when there is one, as region downloads do. Activating another collection hides the archive.
- `GET /archives/{id}` answers `503` instead of `404` while the library or the archive cannot be read.
- `talus serve` removes temporary files that killed imports and slices left behind. Let imports and slices started by an older version finish before starting this one, because it treats their files as abandoned.

### Fixed

- **iOS and macOS**: a damaged active pack can be repaired by downloading it again, a download checks free space first, one unreadable waypoint no longer hides the rest, and special characters in a track name no longer make its file unreadable. Errors now appear inside the open sheet, and deleting a pack, track or waypoint asks first.
- **Android**: recording continues with the screen off, and a track interrupted by a crash or a failed save is recovered. Damaged packs and half-finished downloads can be downloaded again, downloads can be stopped and resumed, a failed map load offers a retry, and packs show their map data credits. Only debug builds accept the `auto_download` launch extra.
- **Android tracks**: tracks over 16 MiB are listed, and one that cannot be drawn says why and can still be shared or deleted. The map opens before the track list is read. A long recording no longer slows down with every point, and adds a point only after 2 meters. After a recording was cut off, the next start says when it stopped and which track holds it. New tracks are named in the phone's local time, and lines stay apart where a file has a gap.
- **Leadville trip pack**: source downloads retry after a failed connection.
- Canceling an acquisition removes the script's staging data, and a very long Valhalla output line no longer blocks a routing build.
- `talus pack build` finds archives when the library has an active collection.
- Reactivating a collection keeps the live copy until its replacement is in place, and a resumed copy sync replaces a stale signature of the same size.
- Track, document, and pack-slice uploads may take up to 5 minutes instead of 5 seconds. Long document names keep their extension.
- The web app separates an unreachable server from missing data and retries. Dismissing the operator token prompt drops the pending delete or download.
- `scripts/check-local.sh` fails a gate when an early command in it fails.
- Climb and descent for each leg, and the distances in the elevation profile, were wrong with a real Valhalla server, which reports elevation distances in meters.
- After a crash during an install or activation, the next start puts back the version that was set aside. A damaged `jobs.json` is kept as `jobs.json.corrupt-<time>` instead of blocking every operation, and archives and packs can be deleted when the disk is full.
- The search check in Rig health queries the search index, so a missing or damaged index is reported.
- **Web**: map layers that failed while the rig was unreachable load when it returns. The status dot turns red when the rig goes away while the page is idle. A view that fails to download offers a retry and keeps the map open. Saves and route requests time out instead of waiting forever. Switching the search pack no longer leaves "Searching…" on screen.
- **Signature checks**: an empty `-pubkey` or `-sha256` value is a usage error instead of turning the check off, and `talus collection sync` transfers only the files the collection manifest declares.
- **Saved data**: two devices that edit different fields of one waypoint both keep their change. Length limits count characters, file names keep accents, and GPX files that are not UTF-8 are read correctly. The GPX export keeps tracks with unreadable elevations and times without an offset.
- **Import and packs**: `talus import` works while a collection is active and repairs a damaged archive. Slicing without an archive ID picks the basemap that covers the request. An interrupted import or slice removes its temporary files, and `talus pack fetch` resumes through proxies that ignore `Range`.
- **Collections**: activation, rollback, region downloads, imports and archive deletion no longer interfere with each other. Activating by ID picks version 1.10 over 1.9, and a rollback that would change nothing is refused.
- **Region downloads**: a script that dies, or whose server was killed, no longer leaves processes running (the second case on Linux only). Progress meters no longer fill the job log, and unfinished jobs stay listed.
- **`talus.local`**: works without a default route, on every network link, and after an address change. A second server on a busy port no longer withdraws the first one's records.
- **Deleting**: the trip pack being shared cannot be deleted, nor can an archive while the active collection's manifest is unreadable.
- **Routing**: heights sit at their real distance along winding routes, a route through the gap between two installed regions shows the coverage warning, and the bounding box of a route that crosses the antimeridian follows the route the short way round instead of spanning the whole world.
- **Web**: a GPS recording survives a reload and no longer starts at an old position. Editing a waypoint sends only what changed. New downloads stay in the job list, layers installed while the map is open are drawn, tracks across the antimeridian are drawn the short way, and the app opens when the browser blocks site data.

## [0.2.0] - 2026-12-15

Field-complete release: multi-stop routing, an offline measure tool, GPX export, and rig-state backup, plus matching waypoint, track, and pack features in the iOS, macOS, and Android apps.

### Added

- **Multi-stop routing**: `POST /api/route` returns per-leg distance and duration (`legs`) and total `ascentMeters` and `descentMeters` next to the existing elevation profile. The web route panel adds, reorders, and removes intermediate stops, shows total ascent and descent in the active units, and highlights the matching map position while you scrub the elevation profile.
- **Measure tool**: the `#measure-toggle` map control measures multi-leg distance (`mi` or `km`) and true bearing from map clicks, with no network requests.
- **GPX export**: `GET /api/user/export.gpx` downloads every saved waypoint and track as one GPX 1.1 file. The Trips panel has an Export GPX button.
- **Rig-state backup**: `POST /api/operator/backup` (operator token required) writes a `.tar.gz` of an online `user.sqlite` snapshot and `jobs.json` to `<state>/backups/` and returns `{path, sizeBytes, sha256}`. The Field & Rig view has a Backup Rig State button.
- **Waypoint categories**: Camp, Trailhead, Water, Hazard, Fuel, and Pass icons on map pins and in the waypoint list, plus inline note editing.
- **iOS and macOS**: multi-pack storage with an active pack switcher, an offline GPS location marker, an atomic GPX 1.1 track recorder and viewer with share export, and offline waypoint pins with distance and bearing.
- **Android**: offline waypoints (long-press the map or save from search) with Camp, Trailhead, Water, and Hazard categories and GPX 1.1 export, a live distance and bearing readout, Share GPX for recorded tracks, and a rig URL and QR manifest parser.
- **End-to-end coverage**: `tests/e2e/v020-nav-backup.e2e.test.ts` checks the GPX export, the backup authorization and archive contents, and the measure tool in WAN-blocked headless Chromium.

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
