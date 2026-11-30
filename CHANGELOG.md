# Changelog

All notable changes to **Talus** are documented in this file.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
