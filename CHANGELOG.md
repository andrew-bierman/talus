# Changelog

All notable changes to **Talus** are documented in this file.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Precision Cartographic Instrument UI/UX Polish Pass (`apps/web/`, `apps/android/`)**:
  - **Architectural Daylight & Night Cabin visual language**: Replaced warm parchment/forest-green/pill-soup styling across web and Android with frosted Daylight neutrals (`rgba(255,255,255,0.92)`, `1px` slate hairlines, `#0f172a` ink, alpine cobalt `#2563eb` accent) and deep obsidian Night Cabin (`#0b0d10` + `rgba(17,20,25,0.88)` frosted panels), sentence-case section headers, flat hairline-divided rows, and single-line dot-separated metadata.
  - **Map Cockpit ergonomics (`apps/web/`)**: Added floating **Region Quick-Jump** pill (`Leadville · San Juans · Moab`) auto-synced to regional search packs, viewport-filtered `In view (N) / All (M)` **`LayersPopover`**, themed MapLibre scale bar + persisted `mi / km` units toggle, Route **`⇅ Swap` / `Clear` / `Export GPX`** (client-side GPX 1.1), keyboard shortcuts (`/`, `L`, `D`, `1–4`, `Esc` + `?` rail popover), and a zero-collision responsive `390×844` mobile/cabin grid.
  - **Grouped Library, CO–UT SVG coverage mini-maps & inline Field Reference forms (`apps/web/`)**: Organized 17+ installed archives into collapsible region groups with search & `All / Installed / Available` filters, rendered 100% offline pure-SVG Utah/Colorado coverage mini-maps (`CoverageMiniMap.tsx`), added collapsible `Trips & packs` sections (`+ New` waypoint toggle, waypoint search filter, `.gpx` track download) + 2-step QR mobile-pairing instructions, and wired inline `+ New advisory` (`POST /api/user/advisories`) and `+ Upload manual` (`POST /api/user/documents`) forms in `ReferenceView`.
  - **Android v3 Full-Bleed Map Cockpit (`apps/android/`)**: Replaced the stacked card layout with an 85%+ full-bleed edge-to-edge MapLibre Native canvas, frosted top search omnibox, vertical vector tool rail (`Layers`, `Daylight / Night Cabin`, `Follow GPS`, `Record / REC`), tabular telemetry footer, and hairline Material 3 bottom sheets, verified offline in Airplane Mode on the headless KVM emulator.
- **Overlanding v3: Live Region Acquirer, Map BBox Draw & Feature Inspector, Offline ISO 18004 SVG QR, Android v2 Trail App & Moab / 3-Region Valhalla Proof**:
  - **Live allowlisted background region acquirer (`acquire.go`)**: Upgraded `POST /api/operator/catalog/{id}/acquire` (`202 Accepted`) to run `scripts/prepare-region.sh` in the background for the 5 curated Western US presets (`skipAerial`, `contourInterval`), with live stage/progress job tracking, `GET /api/operator/jobs/{id}/logs` (`256 KiB` `0600` `O_NOFOLLOW` tail), `POST /api/operator/jobs/{id}/cancel` (`-pgid` process-group termination), `POST /api/operator/jobs/{id}/retry`, non-`/tmp` scratch isolation, and SHA-256 verified hot import into `library/*` and `<state>/packs/<region-id>`.
  - **Interactive Map BBox draw, clickable Feature Inspector & 100% offline SVG QR (`apps/web/`)**: Added interactive rubber-band BBox drawing (`[west, south, east, north]` + km² area HUD -> 1-click Pack Slicer handoff), clickable BLM/MVUM/contour **Feature Inspector** card (agency ownership, motorized vehicle classes, seasonal open dates, contour m/ft elevation + `Route to` & `Save waypoint`), pure-TypeScript zero-dependency ISO/IEC 18004 SVG QR encoder (`QrModal.tsx`) for mobile pack manifest & LAN URL handoff, and live Catalog Acquisition UI with progress bar, streaming log tail, and cancel/retry controls.
  - **Android v2 Trail App (`apps/android/`)**: Added multi-pack manager (`packs/<packId>/` + active-pack switcher + rig `/api/packs` discovery), live GPS blue-dot follow + atomic offline **GPX 1.1** track recorder & saved-track overlay viewer (`TrackRecorder.kt`), offline BLM/MVUM/contour/hillshade/aerial & Night Cabin MapLibre Native style builder (`MapStyleBuilder.kt`), and Airplane-Mode KVM emulator multi-pack + GPX proof.
  - **Moab & Canyonlands Rim out-of-state proof & 3-region Valhalla routing (`scripts/prepare-region.sh`, `docs/regional-prep.md`)**: Hardened statewide National SMA `ogr2ogr -clipsrc -explodecollections` clipping (`28.87 MB -> 683.5 KB`, `42.2x` smaller), verified full 6-layer **Moab & Canyonlands Rim, UT** build (`40.55 MB` collection + `1,493` offline POIs in `206.69 s`, `389.86 MiB` peak scratch), and built a unified offline 3-region Valhalla routing graph (`Leadville` + `San Juans` + `Moab`, `14.94 MB` `valhalla_tiles.tar` in `9.86 s`).
- **Standalone Bun + React 19 + TypeScript 7 + Tailwind CSS v4 web client (`apps/web/`)**:
  - Migrated the embedded field explorer into `@talus/web` (`Bun.build` + `@tailwindcss/cli` -> `ui/app.js` + `ui/style.css`, embedded via `//go:embed ui` with zero runtime JS server and zero CDN requests), verified by `tsc --noEmit` and `@talus/web` unit + WAN-blocked headless Chrome suites.
  - Redesigned workspace around a 52px Lucide icon rail + quiet rig health indicator and 4 views: full-bleed **Map Cockpit** (floating search omnibox, compact `Map layers` popover with `ⓘ` provenance/legal disclosures, subtle corner `Map key`, and `tabular-nums` Field HUD), **Trips & packs** slide-over (corridor/viewport Pack Slicer + waypoints + GPX tracks), full-width Jellyfin-style **Library & regional catalog** grid, and two-column **Field reference & rig** view, including dark-themed MapLibre controls in Night Cabin mode.
- **Gaia/CalTopo-grade offline cartography & embedded `Noto Sans` SDF glyphs**:
  - Deterministic offline `Noto Sans Regular` and `Noto Sans Medium` SDF font glyph generator (`packages/web-assets/glyphs.mjs`, `291,154` B / `284.3 KiB` total under SIL OFL-1.1) served via `/vendor/glyphs/{fontstack}/{range}` with valid empty-stack protobuf fallback for unbundled Unicode blocks.
  - Distinct agency public-land tints (BLM, USFS, NPS, State, USFW/BOR, Private) and cased year-round vs dashed seasonal/4x4 USFS MVUM styling across both GeoJSON and Tippecanoe vector `.pmtiles` overlays, plus weighted index/minor USGS 3DEP topographic contours (`role: "contours"`).
- **On-demand BBox / GPX Corridor Pack Slicer (`talus pack slice`, `/api/packs`)**:
  - CLI and Huma v2 API (`GET /api/packs`, `POST /api/packs/slice`, HTTP 206 `Range` `/packs/{id}/{file}`) slicing custom viewport bboxes or buffered GPX corridors, subsetting `search.sqlite` strictly via R-Tree `place_bounds`, rejecting disjoint bboxes (`422`), and interactive UI preview/download in the `Rig` tab.
- **Western US Region Catalog & Multi-Region Vector PMTiles Pipeline**:
  - `GET /api/catalog` + token-gated `POST /api/operator/catalog/{id}/acquire` covering 5 Western US backcountry regions (`leadville-central-rockies`, `san-juans-alpine-loop`, `moab-se-utah`, `colorado-statewide`, `utah-statewide`) with live installed-layer bbox intersection.
  - Parameterized `scripts/prepare-region.sh` + [`docs/regional-prep.md`](docs/regional-prep.md) compiling BLM, USFS MVUM, and 20 m 3DEP contours into Tippecanoe vector `.pmtiles`, proved on the multi-county **San Juan Mountains & Alpine Loop** corridor (`33.58 MB` 6-layer collection + `501` POIs in `88.4 s`).
- **Valhalla `overland_4x4` Routing, Elevation Sparkline & Live GPS Breadcrumb Recorder**:
  - Track-preferring `overland_4x4` routing profile + inline/`/height` `elevationProfile` rendered as an inline SVG elevation sparkline, plus live `Follow GPS` and `watchPosition` breadcrumb track recording with one-click GPX persistence to `/api/user/tracks`.
- **Collapsible 4-tab field explorer & Night Cabin theme (`ui/`)**:
  - Reorganized cabin and desktop explorer around four WAI-ARIA tabs (`Layers`, `Navigate`, `Field Notes`, `Rig`) with a collapsible full-bleed map drawer, responsive narrow-screen (`390x844`) layout, Daylight / Night Cabin low-glare theme toggle (`localStorage` persisted), and continuous opacity sliders for hillshade, orthoimagery, and GeoJSON overlays.
- **Persistent WAL `user.sqlite` Field Notes store (`FL-11`)**:
  - Added `userdata.go` (`modernc.org/sqlite` in WAL mode inside `-state` / `TALUS_STATE_DIR` / `TALUS_STATE`) and typed Huma v2 endpoints `GET/POST/DELETE /api/user/waypoints`, `/api/user/tracks` (strict GPX XML bounds/points validation up to 8 MiB), `/api/user/documents` + `/api/user/documents/{id}/download` (JSON base64 & `multipart/form-data` up to 16 MiB, `nosniff` + sanitized `Content-Disposition`, rejecting HTML/SVG/JS), and `/api/user/advisories` (dynamic UTC `expired` evaluation), isolated across collection stage/activate/rollback.
- **Ed25519 manifest signing & verification (`FL-11`)**:
  - Added `talus keygen -out <prefix>`, `talus pack sign -key` / `talus pack verify -pubkey`, and `talus collection sign -key` with `-pubkey` enforcement across `collection stage`, `sync`, and `inspect`.
- **Preparation resource profiler, Planetiler evaluation & online backup drill (`FL-02` / `FL-11`)**:
  - Added `bun run profile:prep` (`scripts/profile-prep.sh`) and [`docs/preparation.md`](docs/preparation.md) measuring per-stage `wait4` peak child RSS, scratch high-water footprint, bounded `-Xmx2g` corridor vs `-Xmx6g` state Planetiler recipes, and online `VACUUM INTO` + `restic`/`tar.gz` cold-restore proofs.
- **Automated two-node WAN-blocked field acceptance simulation**:
  - Added `bun run test:field-sim` (`scripts/field-acceptance.sh` + [`docs/field-acceptance-sim.md`](docs/field-acceptance-sim.md)) orchestrating Home Rig -> Field Rig `rsync` collection transfer, WAN-blocked headless Chromium 5-layer + FTS5 search + Valhalla routing + Kiwix ZIM delivery, mid-stream interrupted `Range` trip-pack resume, and corrupted + `SIGKILL` `v2` staging + cold restart recovery.

## [0.1.0] - 2026-11-29 — Leadville Offline Field Appliance Milestone

### Added

- **Single-binary Go + Huma v2 appliance core (`talus`)**:
  - Content-addressed immutable library (`library/<sha256>/`) with PMTiles v3 (`mvt`, `png`, `jpeg`, `webp`, `avif`) and WGS84 GeoJSON import, full SHA-256 verification, and HTTP `206 Partial Content` + `ETag` byte-range serving.
  - Typed OpenAPI 3.1 API (`talus openapi`, `/openapi.json`, `/docs`): `GET /health`, `GET /api/library`, `GET /api/capabilities`, `GET /api/search`, `POST /api/route`, `GET /api/collections`, and `GET /api/discovery`.
- **Zero-CDN embedded MapLibre GL field explorer (`ui/`)**:
  - Bundled locally via Bun `1.4.5`, Turborepo, and Portless (`http://talus.localhost:1355`) with zero external network requests.
  - Composited vector basemap, USGS 3DEP shaded-relief hillshade, USDA/USGS aerial orthoimagery, and BLM / USFS MVUM overlays with visible vintages, licenses, feature click inspection, and legal-access disclaimers.
  - Local GPX 1.1 track/route/waypoint preview, browser geolocation, offline SQLite FTS5 place search panel, interactive local Valhalla route planner with turn-by-turn maneuvers and seasonal MVUM legality warnings, and viewport coverage-edge feedback.
- **Portable trip packs & resumable transfer (`talus pack`)**:
  - `talus pack build|verify|find|fetch` packaging `map.pmtiles`, read-only SQLite FTS5 + R-Tree `search.sqlite` (`modernc.org/sqlite`), and SHA-256 `manifest.json` with `.partial` HTTP `Range` + `If-Match` resumption and corruption rejection.
- **Versioned staged collections & rollback (`talus collection`)**:
  - `collection.json` provenance/digest/dependency manifests and `talus collection list|inspect|build|stage|sync|activate|rollback` using `rsync` or resumable verified copy across `versions/`, `staging/`, and atomic `active`/`previous` symlinks.
- **Authenticated operator controls & rig discovery**:
  - Constant-time `TALUS_OPERATOR_TOKEN` operator endpoints (`POST /api/operator/collections/{id}/activate`, `POST /api/operator/collections/rollback`, `GET /api/operator/jobs`, `GET /api/operator/services/health`), `flock`-locked `jobs.json` ledger, strict zero-host-Docker-socket isolation, and opt-in RFC 6762/6763 `talus.local` mDNS responder (`-mdns` / `TALUS_MDNS=true`).
- **Leadville, Colorado reference recipes, local CI & fault drills**:
  - Reproducible acquisition scripts for Protomaps OSM, BLM SMA, USFS MVUM (`scripts/leadville.sh`), USGS 3DEP Float32 DEM hillshade, and NAIP orthoimagery (`scripts/terrain.sh`), plus hardened Docker Compose overlays (`compose.yaml`, `compose.pilot.yaml`, `compose.pack.yaml`) for Martin, Kiwix, and Valhalla.
  - Canonical 8-gate local CI runner (`bun run check` / `scripts/check-local.sh`), workstation benchmark suite (`scripts/benchmark.sh`), and cgroup-constrained (`MemoryMax=256M`, `CPUQuota=200%`, `GOMAXPROCS=2`, `GOMEMLIMIT=128MiB`) + `SIGKILL` / storage-disconnect / write-exhaustion fault-injection drills (`bun run drill:faults` / `scripts/fault-drill.sh`, `docs/benchmarks.md`).
- **Native offline mobile clients (`apps/android`, `apps/ios`)**:
  - **Android** (`apps/android/`): Kotlin `2.4.21` + Jetpack Compose BOM `2026.11.01` + MapLibre Native `13.8.0` + bundled SQLite client, verified offline in Airplane Mode on headless KVM emulator against the Leadville trip pack.
  - **iOS** (`apps/ios/`): Swift `6.4` strict-concurrency `TalusPackCore`, SwiftUI `TalusApp` (`NWBrowser` Bonjour + MapLibre Native wrapper), `TalusPackCoreTests`, and `verify-contracts.mjs` OpenAPI 3.1 / fixture verifier.
- **Open-source documentation, governance & tracking**:
  - Canonical [`ROADMAP.md`](ROADMAP.md) checklist, in-repo Beads issue graph (`.beads/issues.jsonl`), `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `NOTICE`, and GitHub issue/PR templates.
