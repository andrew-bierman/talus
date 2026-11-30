# Talus Roadmap

> **Built for Where the Pavement Ends.** Offline overlanding maps, access context, routing, and field references — grounded on your own hardware.

This file is the canonical checkbox source of truth for Talus product readiness across the [product brief](docs/product.md), [prioritized backlog (`FL-01`..`FL-11`)](docs/backlog.md), [stack blueprint](docs/stack.md), [Leadville field workflow plan](docs/plans/003-complete-leadville-field-workflow.md), GitHub Issues ([#1](https://github.com/andrew-bierman/fieldlibrary/issues/1), [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2), [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3), [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5)), and in-repo Beads tracking (`.beads/`, `bd list`).

Items are checked off (`[x]`) **only** when verified by reproducible tests or measured runs on `pilot/leadville` ([PR #4](https://github.com/andrew-bierman/fieldlibrary/pull/4)). Physical hardware, macOS/Xcode, and hosted-CI gates remain explicitly unchecked until executed on target hardware.

---

## Backlog Index (`FL-01` – `FL-11`)

| ID | Priority | Milestone | Bead | GitHub | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `FL-01` | P0 | Colorado sources, vintages & MVUM access semantics | `talus-01` | [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) | `explorer-api` | Archives verified (`0e7539a`, `a6aadc0`); API/UI surfacing active |
| `FL-02` | P0 | Repeatable preparation recipes & resource profile | `talus-02` | [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) | `collections-ops` | GDAL & Osmium recipes verified (`a6aadc0`); RAM/Planetiler open |
| `FL-03` | P0 | Service interoperability, capabilities, search & routing | `talus-03` | [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) | `explorer-api` | Compose services proved (`0e7539a`); typed APIs active |
| `FL-04` | P0 | Field hardware & operational benchmark baseline | `talus-04` | [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) | `collections-ops` | Host benchmark suite active; physical Pi/N100 gates open |
| `FL-05` | P1 | Provider provenance, disk budget & resumable catalog | `talus-05` | [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) | `collections-ops` | Pack HTTP resume verified (`cdee4f5`); collection catalog active |
| `FL-06` | P0 | Versioned collection manifests & dependency degradation | `talus-06` | [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) | `collections-ops` | In progress |
| `FL-07` | P0 | Offline field explorer layers, GPX/GPS, search & routing | `talus-07` | [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) | `explorer-api` | Basemap, overlays & GPX/GPS verified (`1ca7afe`); rasters/search/route active |
| `FL-08` | P0 | Staged transfer (`rsync`), verification, promotion & rollback | `talus-08` | [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) | `collections-ops` | In progress |
| `FL-09` | P1 | Authenticated operator controls, job ledger & `talus.local` mDNS | `talus-09` | [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) | `collections-ops` | In progress |
| `FL-10` | P2 | Native Android/iOS trip-pack clients & vehicle trials | `talus-10a` / `10b` / `10c` | [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) | `android-native`, `ios-native`, `verifier` | Native clients active; macOS & 4Runner gates open |
| `FL-11` | P2 | Post-pilot extensions (mutable GPX DB, PDFs, Restic, signatures) | `talus-11` | [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) | `collections-ops` | Planned after collections stabilize |

---

## 1. Appliance Core & Monorepo Foundation

- [x] **Single-binary Go + Chi + Huma v2 server**: Serve embedded web explorer, `/health`, `/docs`, `/api/library`, and OpenAPI 3.1 contract (`/openapi.json` and `./talus openapi`) with `CGO_ENABLED=0` (`0ed2943`, `3b38c47`, `52db7ae`, `98749f9`).
- [x] **Content-addressed immutable library**: Import PMTiles v3 and WGS84 GeoJSON into `library/<sha256>/{archive.*,manifest.json}` via atomic rename, validate header/section bounds and SHA-256 digests (`talus import`, `talus verify`), and serve HTTP 206 byte ranges with strong ETags (`0ed2943`, `0e7539a`).
- [x] **Zero-CDN Bun + Turborepo + Portless workspace**: Prepare local MapLibre GL and PMTiles browser assets via `bun.lock` (`Bun 1.4.5`, `Turbo 2.11.13`) and run isolated local development behind Portless at `http://talus.localhost:1355` (`08af853`, `708ea50`, `98749f9`).
- [x] **Hardened Docker Compose v5.8.1 topology**: Run read-only non-root containers (`cap_drop: [ALL]`, `no-new-privileges`) for core (`compose.yaml`), Leadville services (`compose.pilot.yaml`: Martin 1.16.1, Kiwix 3.8.2, optional Valhalla), and trip-pack serving (`compose.pack.yaml`) (`0ed2943`, `0e7539a`, `715e2f9`).

## 2. Colorado Sources & Repeatable Preparation (`FL-01`, `FL-02`)

- [x] **Leadville vector basemap & agency overlays (`FL-01`)**: Acquire and verify bounded Protomaps OSM basemap (`2,920,747` B, max zoom 14), BLM surface management (`2,246` features), and USFS MVUM roads (`101` features with vehicle class & seasonal fields) (`0e7539a`, [docs/leadville-pilot.md](docs/leadville-pilot.md)).
- [x] **Reproducible 3DEP hillshade & USGS/NAIP aerial archives (`FL-01`, `FL-02`)**: Build `hillshade.pmtiles` (`1,224,847` B, z9–12 PNG) from USGS 3DEP 1 arc-second Float32 DEM and `aerial.pmtiles` (`1,599,529` B, z9–13 JPEG) via GDAL + `go-pmtiles`, proving deterministic offline rebuilds and rejecting invalid non-Float32 DEM inputs (`a6aadc0`, [docs/terrain.md](docs/terrain.md)).
- [ ] **Surface layer roles, vintages & MVUM legality notices (`FL-01`)**: Distinguish vector basemaps, raster terrain/hillshade, raster aerial imagery, and GeoJSON agency overlays in library metadata with source dates, licenses, bounds, and explicit public-lands / seasonal MVUM legal-access disclaimers — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-01`
- [ ] **Record preparation peak RAM/scratch & Planetiler evaluation (`FL-02`)**: Capture peak work-directory footprint, resident RAM, and elapsed time alongside preparation scripts and evaluate bounded local Planetiler vector tile generation — `owner: collections-ops` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-02`

## 3. Portable Trip Packs, Search & Local Routing (`FL-03`)

- [x] **Portable trip-pack format & offline place index**: Package `map.pmtiles`, read-only `search.sqlite` (`modernc.org/sqlite` FTS5 prefix + R-Tree spatial index; 133 Leadville places in `69,632` B), and SHA-256 `manifest.json` via `talus pack build|verify|find` (`9df96c3`, `715e2f9`, [docs/trip-pack.md](docs/trip-pack.md)).
- [x] **Resumable HTTP byte-range pack transfer**: Serve opt-in `/trip-pack/*` routes and resume interrupted downloads into `.partial` staging via `talus pack fetch`, rejecting truncated or same-size corrupted responses and publishing atomically only after SHA-256 and `PRAGMA quick_check` pass (`ab8db2c`, `cdee4f5`, `a30a8d6`).
- [x] **Single-host service proof**: Verify Martin TileJSON/XYZ vector tile delivery, Kiwix English Wikivoyage ZIM serving, and Valhalla 32.3 km auto route calculation across the Leadville pilot rectangle (`0e7539a`).
- [ ] **Typed capability discovery API (`FL-03`)**: Expose `GET /api/capabilities` in Huma v2 / OpenAPI 3.1 reporting independent availability of basemap, overlays, terrain/imagery, local search pack, Valhalla routing, Martin, Kiwix, and trip-pack download — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-03`
- [ ] **Server-side local place search API (`FL-03`)**: Expose `GET /api/search?q=...&bbox=...&limit=...` querying the verified trip pack's `search.sqlite` with coordinates, category, attribution, and clean structured 503 degradation when unconfigured — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-03`
- [ ] **Local Valhalla routing proxy (`FL-03`)**: Expose `POST /api/route` proxying `TALUS_ROUTING_URL` with typed waypoints, costing profile, GeoJSON geometry, distance/duration, graph-coverage warnings, and an explicit disclaimer that OSM routing does not enforce seasonal MVUM legality — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-03`

## 4. Offline Field Explorer Web UI (`FL-07`)

- [x] **Embedded MapLibre explorer & agency overlays**: Preview vector/raster basemaps and toggle independent BLM / USFS MVUM GeoJSON overlays with zero external network requests (`0ed2943`, `0e7539a`).
- [x] **Local GPX 1.1 & browser geolocation**: Load local GPX tracks, routes, and waypoints, reject malformed XML or out-of-range coordinates cleanly, locate device position with permission-denial handling, and warn when tracks fall outside selected map coverage (`1ca7afe`, `b5415c7`).
- [ ] **Terrain, aerial imagery & provenance controls (`FL-07`)**: Toggle basemap, 3DEP hillshade, aerial imagery, BLM ownership, and USFS MVUM layers with visible source vintages, licenses, coverage bounds, and legal-access notices — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-07`
- [ ] **Integrated search, routing & coverage-edge UI (`FL-07`)**: Add offline place search drawer (`/api/search`), interactive Valhalla route panel (`/api/route`) with unavailable-engine fallback, capability status pills (`/api/capabilities`), and viewport coverage-edge indicators, verified in isolated WAN-blocked headless Chrome — `owner: explorer-api` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · `talus-07`

## 5. Staged Collections, Sync & Rollback (`FL-05`, `FL-06`, `FL-08`)

- [ ] **Provider provenance & collection disk budget (`FL-05`)**: Record upstream source provenance, capture/build vintages, coverage bounds, licenses, and total disk footprint in `collection.json` and demonstrate resumable collection acquisition — `owner: collections-ops` · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-05`
- [ ] **Versioned collection manifests & dependency reporting (`FL-06`)**: Validate `collection.json` SHA-256 artifact digests and declared service dependencies, surfacing missing optional artifacts while keeping verified map layers and references usable — `owner: collections-ops` · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-06`
- [ ] **Selective staging, `rsync` transfer, activation & rollback (`FL-08`)**: Implement `talus collection list|inspect|stage|activate|rollback|sync` across isolated `active/`, `staging/`, and `previous/` directories on the library volume, proving interrupted or corrupted staging leaves the active collection intact across restarts and `rollback` restores the prior verified release — `owner: collections-ops` · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-08`

## 6. Operator Controls, Service Lifecycle & Discovery (`FL-09`)

- [ ] **Token-authenticated operator API (`FL-09`)**: Gate `POST /api/operator/collections/{id}/activate`, `POST /api/operator/collections/rollback`, `GET /api/operator/jobs`, and `GET /api/operator/services/health` behind constant-time `TALUS_OPERATOR_TOKEN` (disabled by default when unset) — `owner: collections-ops` · [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) · `talus-09`
- [ ] **Persistent job ledger & container-isolated health probes (`FL-09`)**: Persist stage/sync/activate/rollback job history in separate app state storage and probe external HTTP health endpoints (Martin, Kiwix, Valhalla, Atlas) **without** mounting or exposing the host Docker socket — `owner: collections-ops` · [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) · `talus-09`
- [ ] **Opt-in `talus.local` mDNS discovery (`FL-09`)**: Advertise `talus.local` on the local interface when `-mdns` / `TALUS_MDNS=true` is enabled, paired with explicit LAN IP/URL connection metadata for mobile hotspots that filter multicast — `owner: collections-ops` · [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) · `talus-09`

## 7. Native Offline Mobile Clients (`FL-10`, Issue #5)

- [ ] **Android Jetpack Compose client (`apps/android/`)**: Implement Kotlin 2.4.21, Jetpack Compose BOM 2026.11.01, Android SDK 37.1, and AGP 9.3.1 client with rig URL connection, pack manifest inspection, resumable HTTP Range download, SHA-256 verification before atomic activation, MapLibre Native `map.pmtiles` rendering, and `search.sqlite` FTS5/R-Tree place search — `owner: android-native` · [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) · `talus-10a`
- [ ] **Android headless KVM emulator offline proof**: Fetch and verify the Leadville trip pack on the local KVM emulator, enable airplane mode and stop the Talus server, cold-relaunch the app, and prove offline PMTiles map rendering and `Leadville` SQLite search — `owner: android-native` · [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) · `talus-10a`
- [ ] **iOS Swift 6.4 / SwiftUI client (`apps/ios/`)**: Implement `TalusPackCore` and `TalusApp` targeting Xcode 27.2 / Swift 6.4.2 with OpenAPI 3.1 contract parity, `NWBrowser` `talus.local` discovery + URL fallback, resumable HTTP Range pack downloader, SHA-256 atomic staging, MapLibre Native wrapper, and SQLite FTS5/R-Tree unit tests — `owner: ios-native` · [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) · `talus-10b`

## 8. Benchmarks, Release & Physical Field Gates (`FL-04`, `FL-10`, `FL-11`)

- [ ] **Reproducible local benchmark suite (`FL-04`)**: Add `scripts/benchmark.sh` and `docs/benchmarks.md` capturing real Go binary size, resident memory (RSS), archive scan/verify latency, PMTiles HTTP range-read latency, SQLite FTS5 query latency, and staging disk overhead — `owner: collections-ops` · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-04`
- [ ] **Integrated local release verification (`pilot/leadville` PR #4)**: Pass `go test -race ./...`, `go vet ./...`, `bun install --frozen-lockfile`, `bun run build`, `bun run test:dev`, Compose validation, WAN-disabled container verification, and isolated headless browser checks across all merged branches — `owner: verifier` · [PR #4](https://github.com/andrew-bierman/fieldlibrary/pull/4) · `talus-00`
- [ ] **GitHub-hosted Actions CI gate**: Restore GitHub Actions runner billing so `.github/workflows/checks.yaml` executes and passes on hosted runners before or alongside branch protection enforcement — `owner: verifier` · [PR #4](https://github.com/andrew-bierman/fieldlibrary/pull/4) · `talus-00`
- [ ] **macOS Xcode 27.2 / iOS simulator & iPhone device gate (`FL-10`)**: Execute `swift test`, Xcode 27.2 device build, and airplane-mode Leadville trip-pack playback on macOS + physical iPhone/iPad hardware — `owner: verifier` · [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) · `talus-10b`
- [ ] **Owned low-power hardware & fault-injection gate (`FL-04`)**: Measure cold/warm latency, peak RSS, wall-plug watts, enclosure thermals, disk exhaustion, sudden power loss, and USB SSD / NVMe disconnect recovery on physical Raspberry Pi 4/5 and Intel N100/N150 hardware — `owner: verifier` · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-04`
- [ ] **Complete two-device WAN-disconnected Leadville field acceptance test**: Transfer the Leadville collection to a second physical server, physically disconnect WAN, connect from a fresh client over local Wi-Fi, exercise basemap + hillshade + aerial + BLM + MVUM layers, GPS/GPX, local place search, Valhalla route, and Kiwix reference, and confirm an interrupted update leaves the prior active collection serving after reboot — `owner: verifier` · [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) · [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) · `talus-12`
- [ ] **In-vehicle 4Runner Wi-Fi & projection gate (`FL-10`)**: Validate cold-cache LAN tile delivery, numeric IP + `talus.local` access, wired/wireless CarPlay and Android Auto behavior, and parked cabin browser ergonomics with WAN disabled — `owner: verifier` · [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) · `talus-10c`
- [ ] **Post-pilot library extensions (`FL-11`)**: Evaluate dedicated WAL SQLite storage for mutable GPX/waypoints, personal trail/vehicle PDFs, cached forecasts with explicit expiry, Restic backup restore drills, and publisher-signed release manifests after collections stabilize — `owner: collections-ops` · [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) · `talus-11`
