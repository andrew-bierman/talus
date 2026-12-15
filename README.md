# <img src="ui/talus.svg" alt="" width="34" height="34" align="top"> Talus

[![Release v0.1.0](https://img.shields.io/badge/release-v0.1.0-1f4d3a)](CHANGELOG.md)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache_2.0-334155)](LICENSE)

Talus is a single Go binary that serves offline PMTiles maps, 3D terrain, local SQLite place search, Valhalla routing, and resumable trip packs over local Wi-Fi. Open it in any browser as an offline PWA, or sync a verified pack to the iOS, macOS, and Android apps before leaving signal.

![Talus daylight map view](docs/assets/impeccable-daylight-map.png)
*Daylight map view with active layer controls.*

| Offline 3D terrain over Queenstown, New Zealand | Offline mobile web app on a phone |
| --- | --- |
| ![Offline 3D terrain over Queenstown, New Zealand](docs/assets/terrain-3d-queenstown.png) | <p align="center"><img src="docs/assets/impeccable-mobile.png" width="220" alt="Offline mobile web app on a phone"></p> |

## Features

- **Single static binary**: Serves content-addressed PMTiles v3 archives, WGS84 GeoJSON overlays, offline fonts, and the web UI from one `CGO_ENABLED=0` binary over HTTP `206 Range` requests.
- **Offline 3D terrain and rasters**: Builds Terrarium RGB 3D elevation tiles, multidirectional hillshade, 20 m contours, and aerial imagery from USGS 3DEP or global AWS Mapzen DEMs.
- **Portable trip packs**: Slices any bounding box or buffered GPX route into a `trip-pack/` directory (`map.pmtiles` plus SQLite FTS5 and R-Tree `search.sqlite`) with resumable downloads and Ed25519 signature checks.
- **Global region builder**: Prepares OpenStreetMap basemaps, terrain, public-land overlays, and POIs for built-in presets or any WGS84 bounding box via `scripts/prepare-region.sh` or `/api/operator/regions/acquire`.
- **Local search, routing, and field notes**: Queries local SQLite place indexes, proxies optional Valhalla `overland_4x4` routing with multi-stop legs and ascent or descent totals, measures distance and bearing on the map, and stores waypoints, GPX tracks, PDF or Markdown manuals, and advisories in `user.sqlite`. `GET /api/user/export.gpx` exports them as one GPX 1.1 file.
- **Atomic collection updates**: Stages, activates, and rolls back versioned `collection.json` releases through `active` and `previous` symlinks without interrupting open map readers.
- **Web PWA and native apps**: Embeds an installable React offline PWA and pairs over local Wi-Fi or `talus.local` mDNS with native SwiftUI (`apps/ios` for iOS 18+ and macOS 15+) and Jetpack Compose (`apps/android`) clients.
- **Token-gated operator controls**: Protects region acquisition, collection switches, archive or pack deletion, and `user.sqlite` backups behind `TALUS_OPERATOR_TOKEN` with no host Docker socket access.

## Quickstart

Requires [Go 1.27.4](https://go.dev/dl/), [Bun 1.4.5](https://bun.sh), and `curl`.

### Run locally

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
scripts/demo.sh
./talus serve
```

Open `http://127.0.0.1:8090`. `scripts/demo.sh` downloads and SHA-256 verifies a 6.6 MB OpenStreetMap sample of Florence; once imported, `./talus serve` runs without internet access.

### Prepare a region

Build a catalog preset or any custom WGS84 bounding box (`west,south,east,north`):

```sh
scripts/prepare-region.sh \
  --region queenstown-southern-alps-nz \
  --out .local-tmp/regions/queenstown

./talus serve \
  -library .local-tmp/regions/queenstown/library \
  -pack .local-tmp/regions/queenstown/trip-pack
```

### Run with Docker Compose

```sh
# Read-only core server on 127.0.0.1:8090
docker compose up -d --build

# Full stack with Kiwix (:8091), Martin (:8092), Valhalla (:8093), and trip-pack route
TALUS_PACK_USER="$(id -u):$(id -g)" \
  docker compose -f compose.yaml -f compose.pilot.yaml -f compose.pack.yaml --profile routing up -d --build
```

### Run checks and end-to-end tests

```sh
bun run check
bun run test:e2e
```

## Repository layout

```text
main.go                 Go entrypoint embedding compiled ui/ assets
internal/
  server/               HTTP server, OpenAPI 3.1 handlers, PMTiles library, collections, operator jobs, mDNS
  places/               SQLite FTS5 and R-Tree offline place search index
apps/
  web/                  React 19 + TypeScript offline PWA (src/features/{map,trips,library,rig}/, src/components/, src/lib/)
  ios/                  SwiftUI app for iOS 18+ and macOS 15+ plus TalusPackCore
  android/              Kotlin + Jetpack Compose + MapLibre Native app
packages/
  web-assets/           Local bundler for MapLibre GL JS, PMTiles, and Noto Sans SDF glyphs
tests/
  integration/          Portless dev proxy and headless browser integration tests
  e2e/                  WAN-blocked headless Chromium end-to-end journeys
scripts/                Region builder, local check gates, fault drills, version bumper, visual QA
docs/                   Architecture, trip-pack spec, regional prep, field deployment, release checklist
```

## Documentation

- [Roadmap](ROADMAP.md)
- [Regional preparation (`prepare-region.sh`)](docs/regional-prep.md)
- [Portable trip packs](docs/trip-pack.md)
- [Field deployment and vehicle hardware](docs/field-deployment.md)
- [Security model](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Third-party notices for bundled assets live in [NOTICE](NOTICE) and [`licenses/`](licenses/). Geographic datasets are not committed to Git and retain their source licenses and attributions inside each archive's `manifest.json`.
