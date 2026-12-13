# <img src="ui/talus.svg" alt="" width="36" height="36" align="top"> Talus

**Offline overlanding maps, grounded on your own hardware.**  
*Built for Where the Pavement Ends — heavy maps, light footprint.*

[![Go 1.27.4](https://img.shields.io/badge/Go-1.27.4-00ADD8?logo=go&logoColor=white)](go.mod)
[![Bun 1.4.5](https://img.shields.io/badge/Bun-1.4.5-fbf0df?logo=bun&logoColor=14151a)](package.json)
[![React 19 + TS 7](https://img.shields.io/badge/React_19-TypeScript_7-61DAFB?logo=react&logoColor=14151a)](apps/web/package.json)
[![Docker Compose v5.8.1](https://img.shields.io/badge/Compose-v5.8.1-2496ED?logo=docker&logoColor=white)](compose.yaml)
[![Swift 6.4](https://img.shields.io/badge/Swift-6.4-F05138?logo=swift&logoColor=white)](apps/ios/Package.swift)
[![Kotlin 2.4.21](https://img.shields.io/badge/Kotlin-2.4.21-7F52FF?logo=kotlin&logoColor=white)](apps/android/gradle/libs.versions.toml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-173529)](LICENSE)

Talus is a self-hosted geographic library and portable trip-pack appliance for overlanders who plan at home and explore well past cell coverage. Keep regional PMTiles basemaps, USGS 3DEP and global AWS Terrarium terrain, aerial orthoimagery, public-land boundaries, motorized access designations, local SQLite place search, Valhalla routing, and Kiwix references on storage you control — explore over cabin or vehicle Wi-Fi as an installable offline PWA, and carry a SHA-256 verified pack on your phone or tablet when you leave the rig.

[Quickstart](#quickstart) · [Showcase](#field-showcase) · [Architecture](#architecture) · [Roadmap](ROADMAP.md) · [Release Checklist](docs/release-checklist.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

---

## Field Showcase

![Talus Daylight Apple HIG Liquid Glass cockpit showing coordinated top search and workspace capsules, active Leadville region pill, prefix-stripped Map Layers sheet with Apple Green switches, bottom telemetry capsule, and separated bottom-right zoom stack](docs/assets/impeccable-daylight-map.png)
*100% edge-to-edge **Apple HIG Liquid Glass** field cockpit (`@talus/web`) — coordinated non-overlapping spatial zones, active `[ 📍 Leadville ▾ ]` region capsule, `In view` prefix-stripped layer toggles, WCAG AA contrast, and zero external CDN requests.*

| Offline 3D Terrain · Queenstown & Southern Alps, NZ (`45.0° S, 168.7° E`) | Multi-Hemisphere Offline Catalog & Custom WGS84 BBox Acquirer |
| --- | --- |
| ![Talus Daylight Liquid Glass cockpit rendering 3D offline Terrarium DEM mountain relief across Queenstown, Ben Lomond, and Lake Wakatipu in New Zealand with 20 m contours, active 3D toggle, offline place search, and 45.0322 S 168.6610 E telemetry](docs/assets/terrain-3d-queenstown.png) | ![Talus Inset Grouped Library showing Olympic Peninsula WA and Queenstown NZ installed archives, adaptive global SVG coverage mini-maps across NW, NE, and SE hemispheres, and Acquire Custom Region for Chamonix FR](docs/assets/global-library-minimap.png) |
| **100% offline 3D terrain anywhere on Earth (`NW`, `NE`, `SW`, `SE`)** — serving **Queenstown & Lake Wakatipu, NZ** (`45.03° S, 168.66° E`) with local Terrarium RGB `elevation-dem.pmtiles` (`1.35×` relief at `52°` pitch), multidirectional hillshade & 20 m contours, zero Leadville data mounted, and offline SQLite FTS5 search. | **`#F2F2F7` / `#000000` Inset Grouped Library & Offline Region Catalog** with adaptive 4-hemisphere SVG `CoverageMiniMap` graticules (`47.9°N / 123.8°W` Olympic WA, `45.9°N / 6.9°E` Chamonix FR, `45.0°S / 168.7°E` Queenstown NZ), per-archive storage management, and **`Acquire Custom Region`** (`POST /api/operator/regions/acquire`). |

| Distilled Trips & Packs · Compact 2-Row Packs, Pins & GPX 1.1 | Non-Overlapping Mobile PWA (`390×844`) & Native Android Client |
| --- | --- |
| ![Talus Trips and Packs Liquid Glass sheet fitting Pack Slicer, compact two-row Saved Packs, Waypoints, and GPX Tracks together in one frame with shifted bottom telemetry and scale bar](docs/assets/impeccable-trips-view.png) | <p align="center"><img src="docs/assets/impeccable-mobile.png" width="215" alt="Talus 390x844 mobile web cockpit showing non-overlapping bottom capsule rail, scale bar, HUD pill, and zoom stack">&nbsp;&nbsp;<img src="docs/assets/apple-android-cockpit.png" width="215" alt="Talus Android full-bleed Apple Maps Topographic cockpit in Airplane Mode"></p> |
| **Distilled `Trips & Packs` workspace** fitting `Pack Slicer`, compact 2-row `Saved Packs` (`Show · QR · Manifest · Copy URL` + operator delete), `Waypoints`, and `GPX Tracks` in a single frame while shifting telemetry & scale bar clear. | **Zero-collision `390×844` installable mobile PWA & native `apps/android` cockpits** — non-overlapping mobile HUD, scale bar, zoom stack, Vaul draggable sheets, offline `/sw.js` shell cache, and Airplane-Mode MapLibre Native playback. |

---

## Capabilities & Design Principles

| Capability | What Talus Ships | Verification & Safety Contract |
| --- | --- | --- |
| **Immutable Archive Library** | Content-addressed `library/<sha256>/{archive.*,manifest.json}` supporting vector/raster **PMTiles v3** (`mvt`, `png`, `jpeg`, `webp`, `avif`) and WGS84 **GeoJSON** overlays over HTTP `206 Partial Content` + strong `ETag`s. | Atomic publish by `rename(2)`; `talus verify` validates complete SHA-256 digests, PMTiles v3 section bounds, and RFC 7946 coordinates. |
| **Zero-CDN Field Explorer & Offline PWA** | Code-split `apps/web` (`@talus/web`: Bun 1.4.5 `splitting: true` + React 19 `lazy` + TypeScript 7 + Tailwind CSS v4 + TanStack Query + Jotai + `shadcn` / Radix UI + Motion + Vaul + Lucide), installable `/manifest.webmanifest` + `/sw.js` offline service worker (`apps/web/src/sw.ts`), and `Noto Sans` SDF glyphs (`284 KiB`) compiled into `ui/` inside the static `CGO_ENABLED=0` Go binary — 100% edge-to-edge **Apple Liquid Glass** cockpit with offline MapLibre `raster-dem` **3D terrain** (`#terrain-3d-toggle`, `1.35×` relief at `52°` pitch), coordinated non-overlapping spatial zones, active region capsule, WCAG AA contrast (`>= 4.5:1`), Vaul draggable mobile sheets, Inset Grouped Library with adaptive 4-hemisphere SVG coverage mini-maps (`NW`/`NE`/`SW`/`SE`), BBox draw, Feature Inspector, offline ISO 18004 SVG QR codes, and GPX 1.1 export. | Verified via `@talus/web` unit/typecheck suites + 7-journey WAN-blocked headless Chromium E2E suite (`bun run test:e2e`, including zero-Leadville 4-hemisphere & PWA/storage operator proofs, plus `scripts/explorer.test.ts`). `/sw.js` bypasses `/api/*`, `/tiles/*`, `/packs/*`, and `/trip-pack/*` so live rig APIs and HTTP `Range` streams stay fresh. |
| **Corridor Pack Slicer & Global Acquirer** | On-demand BBox or buffered GPX corridor pack slicer (`talus pack slice`, `GET/POST /api/packs(/slice)`, `/packs/{id}/*`), curated 7-region global catalog (`GET /api/catalog`, including **Olympic Peninsula, WA** and **Queenstown & Southern Alps, NZ**), allowlisted `POST /api/operator/catalog/{id}/acquire`, arbitrary WGS84 `POST /api/operator/regions/acquire` (`<= 6° × 6°` anywhere on Earth, optional `buildRouting` Valhalla graph), and offline **Terrarium RGB 3D DEM** (`elevation-dem.pmtiles`, `z9–z11`) + multidirectional hillshade + 20 m contours from USGS 3DEP or global **AWS Mapzen Terrarium**. | Subsets `search.sqlite` strictly via R-Tree `place_bounds`, rejects disjoint or oversized bboxes (`422`), warps slippy DEM grids in Float32 before Terrarium RGB encoding, auto-switches from USGS 3DEP/BLM/MVUM to global Terrarium DEM outside US coverage, and verifies real **Leadville CO**, **San Juans CO**, **Moab UT**, **Olympic Peninsula WA**, and **Queenstown NZ** corridors (`docs/regional-prep.md`). |
| **Field Notes & Signed Releases** | Dedicated WAL `user.sqlite` store (`/api/user/*`) for mutable waypoints, GPX tracks, `nosniff` PDF/Markdown manuals, and expiring advisories, plus offline **Ed25519** manifest signing (`talus keygen`, `pack sign`, `collection sign`, `-pubkey`). | `user.sqlite` stays isolated in state storage across collection activations/rollbacks and snapshots online via `VACUUM INTO` (`docs/preparation.md`). |
| **Portable Trip Packs** | Self-contained `trip-pack/` directory (`manifest.json`, optional `manifest.json.sig`, `map.pmtiles`, read-only `search.sqlite` with FTS5 prefix + R-Tree spatial index) built with `talus pack build` and transferred via `talus pack fetch`. | Resumable `.partial` HTTP `Range` + `If-Match` downloads; corrupt, truncated, or untrusted-signature payloads are rejected before atomic activation. |
| **Staged Collections & Rollback** | Versioned `collection.json` (+ optional `collection.json.sig`) releases managed via `talus collection list\|inspect\|build\|sign\|stage\|sync\|activate\|rollback` using `rsync` or resumable verified copy across `versions/`, `staging/`, and `active`/`previous` symlinks. | Interrupted or corrupted updates leave the active collection serving across restarts (`bun run test:field-sim`); `rollback` restores the prior verified release immediately. |
| **Narrow Operator Boundary & Storage Controls** | Optional operator routes (`/api/operator/*`) gated by constant-time `TALUS_OPERATOR_TOKEN` — collection activation/rollback, live regional acquisition & log streaming, archive/pack storage reclamation (`DELETE /api/operator/library/{sha256}`, `DELETE /api/operator/packs/{id}`), `flock`-locked `jobs.json` ledger, and opt-in RFC 6762/6763 `talus.local` mDNS (`-mdns` / `TALUS_MDNS=true`) + `/api/discovery` LAN fallback. | Operator mutations return `503` when `TALUS_OPERATOR_TOKEN` is unset and `409 Conflict` when deleting an archive referenced by the active collection. **Zero host Docker socket access** from the web server (`SECURITY.md`). |
| **Native Mobile & Desktop Clients** | **Android** (`apps/android`: Kotlin 2.4.21, Jetpack Compose BOM 2026.11.01, MapLibre Native — Apple Maps / iOS 18 HIG full-bleed cockpit with floating capsule search bar, unified right-edge glass control pill, `20.dp` bottom grabber sheet, `#F2F2F7`/`#1C1C1E` inset-grouped drawers, multi-pack switcher, 3D `#007AFF` GPS blue puck, and offline GPX 1.1 recorder) and **Apple (`[iOS, macOS]`)** (`apps/ios`: Swift 6.4 strict concurrency, SwiftUI `TalusIOS` iOS 18+ & `TalusMac` macOS 15+ sharing `com.biermancollective.talus.app`, `NWBrowser` Bonjour + OpenAPI 3.1 parity, and standalone 6.9" App Store screenshot generator). | Android verified end-to-end in Airplane Mode on headless KVM emulator; Apple `swift test`, iOS Simulator, signed `.ipa`, and native `TalusMac` builds verified on macOS alongside Linux OpenAPI 3.1 contract parity. |
| **Honest Access Semantics** | Preserves agency attributes and surfaces source vintages, licenses, and coverage edges where users encounter them. | Explicitly warns that OpenStreetMap routing does **not** enforce USFS MVUM seasonal dates, vehicle classes, or emergency closures. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Prep["Build & Preparation"]
    Workspace["Bun 1.4.5 + Turborepo\n@talus/web (React 19 + TS 7 + Tailwind)\n@talus/web-assets + Portless (:1355)"]
    Recipes["Dataset Recipes\nprepare-region.sh · Protomaps · GDAL 3DEP\nTippecanoe BLM/MVUM/Contours · Osmium"]
  end

  subgraph Rig["Talus Appliance (Go 1.27.4 + Chi + Huma v2 · OpenAPI 3.1)"]
    Core["talus binary\n/api/library · /api/capabilities\n/api/search · /api/route\n/api/collections · /api/discovery\n/api/operator/* (token-gated)"]
    Store[("Immutable Storage\nlibrary/<sha256>/\nversions/ · staging/ · active\ntrip-pack/ (PMTiles + FTS5/R-Tree)")]
    Engines["Optional Companion Services\nMartin (XYZ) · Valhalla (Route) · Kiwix (ZIM)"]
  end

  subgraph Field["Offline Field Clients (Trusted LAN / Disconnected)"]
    Web["Embedded MapLibre Explorer\nBasemap · Rasters · Overlays · GPX"]
    Android["Android App (apps/android)\nKotlin 2.4 · Jetpack Compose · MapLibre"]
    IOS["iOS & macOS App (apps/ios)\nSwift 6.4 · SwiftUI · MapLibre"]
  end

  Workspace -->|"embeds ui/vendor"| Core
  Recipes -->|"talus import / collection / pack"| Store
  Store <-->|"SHA-256 + HTTP 206 Range"| Core
  Core <-->|"HTTP health & route proxy"| Engines
  Core -->|"local Wi-Fi / talus.local"| Web
  Core -->|"resumable Range pack fetch"| Android
  Core -->|"resumable Range pack fetch"| IOS
```

---

## Quickstart

### 1. Run the 6.6 MB Florence demo locally

Install [Go 1.27.4](https://go.dev/doc/devel/release#go1.27.4), [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5), and `curl` on Linux. From the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
scripts/demo.sh
./talus serve
```

Open `http://127.0.0.1:8090` in a WebGL 2 browser. `scripts/demo.sh` downloads a 6.6 MB Florence OpenStreetMap sample and verifies its SHA-256 (pass a local `.pmtiles` path to skip downloading). `bun run build` prepares MapLibre GL JS and PMTiles assets locally and embeds them into `./talus`. Once provisioned, `./talus` and `library/` run with zero internet connectivity.

### 2. Local development & canonical check suite

Start the local developer loop behind [Portless](https://www.npmjs.com/package/portless) at `http://talus.localhost:1355` (loopback-only, no root or `/etc/hosts` changes):

```sh
bun run dev
```

Run the full local verification suite (repo hygiene, `go vet`, `go test -race`, Bun/Turborepo/Portless build & proxy test, headless WAN-blocked browser check, Docker Compose config validation, iOS OpenAPI/pack contract verifier, and Android unit tests when SDK is configured):

```sh
bun run check
bun run test:e2e
bun run drill:faults
bun run test:field-sim
```

### 3. Deploy with hardened Docker Compose

With the [Docker Compose v5.8.1 plugin](https://github.com/docker/compose/releases/tag/v5.8.1):

```sh
# Core read-only server (loopback :8090 by default)
docker compose up -d --build

# Leadville pilot stack (+ Kiwix :8091, Martin :8092, optional Valhalla :8093, and trip-pack route)
TALUS_PACK_USER="$(id -u):$(id -g)" \
  docker compose -f compose.yaml -f compose.pilot.yaml -f compose.pack.yaml --profile routing up -d --build
```

- Containers run read-only with `cap_drop: [ALL]` and `no-new-privileges:true`. Container UID `65532` requires read access to archives and traverse (`+x`) access to parent directories.
- Set `TALUS_BIND` to a trusted LAN IP (or pass `-listen LAN_IP:8090` to `./talus serve`) and optionally pass `-mdns` / `TALUS_MDNS=true` to advertise `talus.local`.
- Public library routes have no user accounts; keep Talus on a trusted cabin/vehicle LAN, Tailscale/WireGuard VPN, or behind an authenticated TLS proxy. See [SECURITY.md](SECURITY.md).

### 4. Import archives, build trip packs, and stage collections

```sh
# Import and verify a PMTiles v3 or WGS84 GeoJSON archive
./talus import -title 'Leadville basemap' \
  -source https://protomaps.com \
  -license ODbL-1.0 -attribution '© OpenStreetMap contributors' \
  path/to/leadville.pmtiles
./talus verify

# Fetch and verify a portable trip pack (PMTiles + SQLite FTS5/R-Tree) on another device
./talus pack fetch -out leadville-trip http://RIG_IP:8090/trip-pack/manifest.json
./talus pack verify leadville-trip
./talus pack find leadville-trip 'Leadville'

# Stage, verify, activate, or roll back versioned collections
./talus collection stage -library /srv/talus /mnt/inbox/leadville-2026-11
./talus collection activate -library /srv/talus leadville@2026.11.29
./talus collection rollback -library /srv/talus
```

Follow the **[Leadville field pilot](docs/leadville-pilot.md)**, **[terrain & aerial raster recipe](docs/terrain.md)**, and **[trip-pack guide](docs/trip-pack.md)** for full dataset preparation steps.

### 5. Native Android & iOS clients

- **Android (`apps/android/`)**: Build and run unit tests with `./gradlew :app:testDebugUnitTest :app:assembleDebug` (JDK 21+, Android SDK 37.1). See [`apps/android/README.md`](apps/android/README.md) for the reproducible headless KVM emulator Airplane-Mode runbook.
- **iOS (`apps/ios/`)**: Verify OpenAPI 3.1 and pack contract parity on Linux or macOS with `bun apps/ios/scripts/verify-contracts.ts`, and run `swift test` + XcodeGen Simulator/device builds on macOS Xcode 27.2 per [`apps/ios/README.md`](apps/ios/README.md).
- **OpenAPI 3.1 contract**: Browse `/docs` and `/openapi.json` on any running instance, or export offline with `./talus openapi`.

---

## Project Status & Roadmap

Track verified commits, open hardware/field gates, and backlog items (`FL-01`..`FL-11`) in **[ROADMAP.md](ROADMAP.md)** (mirrored in [GitHub Issues](https://github.com/andrew-bierman/talus/issues) and in-repo [`.beads/`](.beads/README.md) via `bd bootstrap --yes && bd list --all`).

> **CI & Hardware Verification Note:** Every merged slice passes `bun run check` locally (`go test -race`, headless WAN-blocked Chromium, Compose v5.8.1 validation, iOS contract parity, and Android unit/emulator proofs). Hosted GitHub Actions (`.github/workflows/checks.yaml`) activates automatically when the repository is published; macOS Xcode 27.2 compilation and two-device / in-vehicle field trials are tracked openly in [ROADMAP.md](ROADMAP.md#8-benchmarks-release-and-field-gates).

---

## Documentation & Community

- **Project & Governance**: [ROADMAP.md](ROADMAP.md) · [CHANGELOG.md](CHANGELOG.md) · [Release checklist (`v0.1.0`)](docs/release-checklist.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [NOTICE](NOTICE)
- **Product & Architecture**: [Product brief](docs/product.md) · [Appliance stack](docs/stack.md) · [Architecture](docs/architecture.md) · [Prioritized backlog](docs/backlog.md) · [Benchmarks (`FL-04`)](docs/benchmarks.md) · [Preparation, signing & backup (`FL-02` / `FL-11`)](docs/preparation.md) · [Two-node field simulation](docs/field-acceptance-sim.md) · [Session handoff](docs/handoff.md)
- **Field Guides & Recipes**: [Regional & statewide prep (`prepare-region.sh`)](docs/regional-prep.md) · [Leadville pilot](docs/leadville-pilot.md) · [Terrain & orthoimagery](docs/terrain.md) · [Portable trip packs](docs/trip-pack.md) · [Field deployment & vehicles](docs/field-deployment.md) · [Dataset sizing](docs/datasets.md) · [Upstream comparison](docs/upstream.md)
- **Native Clients**: [Talus for Android](apps/android/README.md) · [Talus for iOS](apps/ios/README.md)

## License

Talus is licensed under the [Apache License, Version 2.0](LICENSE). Bundled third-party notices are recorded in [NOTICE](NOTICE) and [`licenses/`](licenses/) (`MapLibre GL JS` and `PMTiles` under BSD-3-Clause, and `Noto Sans` offline SDF glyphs under SIL OFL-1.1). Geographic datasets are never committed to Git and retain their publisher licenses and attributions (`ODbL-1.0` for OpenStreetMap, public domain for USGS 3DEP, and respective USDA/USGS, BLM, and USFS terms) inside each archive's `manifest.json`.
