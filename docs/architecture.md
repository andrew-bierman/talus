# Product and architecture

Talus serves overlanders who prepare a geographic library at home and take a selected trip collection into the field. The [product brief](product.md) defines the home-to-field workflow and the acceptance test for a usable offline release.

## Build and integrate

Build the inventory, provenance, publishing workflow and client experience as a standalone project. Use Atlas as the reference for optional engine management and connect existing Atlas instances through standard endpoints. Talus should own the full operator experience for managed services: explain a capability, provision it, show its health and storage use, update it, and recover it. Martin supplies TileJSON and XYZ, Kiwix serves ZIM, and Valhalla builds and serves routing graphs. Operators can run these engines through the optional reference deployment or connect their own servers. Contribute generic fixes upstream as shared engineering needs surface. Maparr overlaps on downloads and library management. The distinct opportunity is serving rights-aware regional collections from standard portable artifacts. TerraSys demonstrates a richer lifecycle and requires software reuse rights to be clarified first. See the [source comparison](upstream.md).

| Boundary | Reference | Next proof |
| --- | --- | --- |
| Prepare | Local import with optional expected digest | Reviewed dataset recipe and resumable acquisition |
| Publish | Immutable PMTiles and JSON sidecar | Regional collections with staged rollback |
| Serve | Go HTTP ranges, optional Martin and Kiwix, and a Valhalla routing profile | Managed-versus-external configuration and shared health reporting |
| Explore | MapLibre basemap with independent agency overlay controls and provenance | Terrain, imagery and source-specific inspection |
| Replicate | Portable directory structure | Resumable transfer and checksum-gated promotion |

## Technology choice

Go covers streaming, file publication and HTTP ranges with its standard library and builds without a runtime dependency. Caddy fits a static-serving or TLS edge role. A Caddy-only reference would need another process for inventory and manifest semantics. Martin is appropriate once XYZ or wider formats are required. Rust has a comparable distribution story and may fit native GIS processing. Elixir/Phoenix is most attractive if durable job orchestration becomes a core workload and Atlas integration dominates. Python fits one-off GDAL or provider processing. Reevaluate before committing to a durable job store.

Keep PMTiles for single-file delivery, MBTiles for client and preparation workflows, COG for source rasters, GeoPackage or GeoParquet for portable vectors, and ZIM for knowledge. Keep routing graphs and geocoder indexes engine-owned. Partition by geography and vintage and budget peak space for the active and staged artifacts. Delay automatic garbage collection and multi-region deduplication until usage justifies them.

## Operator boundary and experience

An operator CLI writes the library. A read-only browser service exposes a fixed set of routes. The container has a read-only root and library mount, without access to host service controls. Protect the library with filesystem ownership and a dedicated mount. Hashes detect drift relative to a trusted manifest. Establish origin with publisher signatures or digests where available. A future web administration surface needs authentication, roles, constrained worker storage, acquisition policy, quotas, and an audit trail.

Give users coverage, source authority, currency, rights and disk footprint before acquisition. Surface ready, incoming, stale and failed resources with a concrete retry or verification action. Keep the explorer centered on the map and distinguish land ownership, legal access and advisories. Use fullscreen browser mode for kiosk scenarios.

## Milestones

1. Prove the Florence archive path end to end. The observed 6,601,156 bytes apply to this sample.
2. Prepare a bounded Colorado collection with basemap, public lands, MVUM, terrain and limited-resolution imagery. Record input, output, peak scratch, elapsed time, and memory. Establish exact rights and access semantics per layer.
3. Remove WAN while retaining local Wi-Fi and open the map from a separate client. Read a local ZIM, route, geocode, and repeat after staging a new release. Measure latency, RSS, throughput, and failure recovery on existing hardware before choosing new equipment.
4. Validate selective promotion, then prioritize browser administration and native clients based on pilot usage. See the [field protocol](field-deployment.md).

Groundwork packages Swift website crawl and archive primitives for offline reading. It is a potential companion for field references and a source of ideas for archive provenance, with no shared server runtime required. Preserve standard interfaces for PackRat and other clients.

## Runtime internals

- **Single static binary**: One `CGO_ENABLED=0` Go binary serves content-addressed PMTiles v3 archives, WGS84 GeoJSON overlays, offline Noto Sans SDF fonts, and the embedded React PWA over HTTP `206 Range` requests.
- **Offline 3D terrain and rasters**: `scripts/prepare-region.sh` and `/api/operator/regions/acquire` build Terrarium RGB 3D elevation DEMs, multidirectional hillshade, 20 m contours, and aerial imagery from USGS 3DEP or global AWS Mapzen DEMs.
- **Portable trip packs**: Slicing a bounding box or buffered GPX route produces a `trip-pack/` directory (`map.pmtiles`, SQLite FTS5 and R-Tree `search.sqlite`, and `manifest.json`) with resumable HTTP `Range` downloads and Ed25519 signature checks.
- **Local search, routing, and user data**: Local search queries `search.sqlite`, optional routing proxies Valhalla `overland_4x4` with multi-stop legs and ascent or descent totals, and `user.sqlite` stores waypoints, GPX tracks, PDF or Markdown manuals, and advisories exported through `GET /api/user/export.gpx`.
- **Optional local assistant**: `POST /api/assistant/ask` gathers context from the search index and `user.sqlite`, then asks a Gemma 4 model through an Ollama server on loopback. It is off unless `TALUS_OLLAMA_URL` is set ([details](assistant.md)).
- **Atomic collection updates**: Versioned `collection.json` releases stage, activate, and roll back through `active` and `previous` symlinks without interrupting open map readers.
- **Token-gated operator controls**: Region acquisition, collection switches, archive or pack deletion, and `user.sqlite` backups require `TALUS_OPERATOR_TOKEN` and never mount the host Docker socket.

## Repository layout

```text
main.go                 Go entrypoint embedding compiled ui/ assets
internal/
  server/               CLI, HTTP server, OpenAPI 3.1 handlers, PMTiles library, collections, operator jobs, mDNS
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
