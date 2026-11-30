# <img src="ui/talus.svg" alt="" width="36" height="36" align="top"> Talus

**Offline overlanding maps, grounded on your own hardware.**  
*Built for Where the Pavement Ends — heavy maps, light footprint.*

Talus is a self-hosted geographic library and portable trip-pack appliance for overlanders who prepare at home and explore well past cell coverage. Keep regional PMTiles basemaps, terrain, aerial imagery, public-land boundaries, motorized access designations, local place search, and offline references on storage you control — browse over cabin or vehicle Wi-Fi, and carry a checksum-verified pack on your phone or tablet when you leave the rig.

- **Single-binary core, zero CDN dependencies**: `CGO_ENABLED=0` Go 1.27.4 server with Huma v2 (OpenAPI 3.1) and an embedded MapLibre GL / PMTiles web explorer bundled locally via Bun and Turborepo.
- **Standard, immutable geographic artifacts**: Content-addressed `library/<sha256>/` archives served over HTTP byte ranges (`206 Partial Content`), portable `trip-pack` directories (`map.pmtiles` + SQLite FTS5/R-Tree `search.sqlite`), and optional Martin, Valhalla, and Kiwix integration.
- **Honest field safety**: Atomic staging and SHA-256 verification before activation, independent capability degradation when optional services are absent, and explicit distinctions between OSM geometry, BLM land context, and USFS MVUM legal designations.

👉 **Track live implementation and hardware gates in [ROADMAP.md](ROADMAP.md)** (mirrored in [GitHub Issues](https://github.com/andrew-bierman/fieldlibrary/issues) and in-repo `.beads/`).

---

## Status at a glance

| Surface | Status on `pilot/leadville` | Notes |
| --- | --- | --- |
| **Go + Huma core & HTTP byte-range library** | Verified locally | Immutable PMTiles v3 & WGS84 GeoJSON import, SHA-256 verify, OpenAPI 3.1 (`/openapi.json`, `./talus openapi`), `/api/capabilities`, `/api/search`, `/api/route`. |
| **Embedded MapLibre field explorer** | Verified locally | Zero-CDN basemap, 3DEP hillshade, aerial orthoimagery, BLM/MVUM overlays + legality notices, GPX 1.1, geolocation, local place search, and Valhalla routing verified in WAN-blocked headless Chrome ([ROADMAP.md](ROADMAP.md#4-offline-field-explorer-web-ui-fl-07)). |
| **Leadville, CO reference pilot** | Verified on single host | Protomaps OSM, BLM, USFS MVUM, reproducible USGS 3DEP hillshade & aerial rasters ([docs/terrain.md](docs/terrain.md)), Martin, Kiwix, and Valhalla ([docs/leadville-pilot.md](docs/leadville-pilot.md)). |
| **Portable trip packs & resumable transfer** | Verified locally | `talus pack build\|verify\|find\|fetch` with `.partial` HTTP Range resume and corruption rejection ([docs/trip-pack.md](docs/trip-pack.md)). |
| **Staged collections & operator boundary** | Verified locally | Versioned `collection.json`, `talus collection` (`rsync`/copy stage, activate, rollback), constant-time `TALUS_OPERATOR_TOKEN` API, persistent `jobs.json`, zero-Docker-socket HTTP health probes, and opt-in `talus.local` mDNS ([docs/benchmarks.md](docs/benchmarks.md)). |
| **Native Android & iOS clients** | Android verified on KVM; iOS gated on macOS | Android Jetpack Compose (`apps/android`) verified offline in airplane mode on KVM emulator; Swift 6.4 / SwiftUI (`apps/ios`) contract-verified on Linux, awaiting macOS Xcode 27.2 build/simulator gate ([#5](https://github.com/andrew-bierman/fieldlibrary/issues/5)). |
| **Hosted CI & physical field hardware** | Open gates | Local Go race/vet, Bun/Portless, Compose config, Android KVM, and WAN-off headless browser suites pass on `pilot/leadville` while GitHub Actions runner billing and two-device / Pi / N100 / 4Runner trials remain open ([ROADMAP.md](ROADMAP.md#8-benchmarks-release--physical-field-gates-fl-04-fl-10-fl-11)). |

---

## Architecture

```mermaid
flowchart LR
  subgraph Prep["Build & Preparation"]
    Workspace["Bun 1.4.5 + Turborepo\nPortless (:1355 dev proxy)"]
    Recipes["Dataset Recipes\nProtomaps · GDAL 3DEP/NAIP\nBLM · USFS MVUM · Osmium"]
  end

  subgraph Rig["Talus Appliance (Go 1.27.4 + Chi + Huma v2)"]
    Core["talus binary\nEmbedded Web UI + OpenAPI 3.1"]
    Store[("Immutable Storage\nlibrary/<sha256>/\ntrip-pack/ (PMTiles + FTS5/R-Tree)")]
    Engines["Optional Companion Services\nMartin (XYZ) · Valhalla (Route) · Kiwix (ZIM)"]
  end

  subgraph Field["Offline Field Clients (Trusted LAN / Disconnected)"]
    Web["Embedded MapLibre Explorer\nBasemap · Rasters · Overlays · GPX"]
    Android["Android App (apps/android)\nKotlin 2.4 · Jetpack Compose · MapLibre"]
    IOS["iOS App (apps/ios)\nSwift 6.4 · SwiftUI · MapLibre"]
  end

  Workspace -->|"embeds ui/vendor"| Core
  Recipes -->|"talus import / pack build"| Store
  Store <-->|"SHA-256 + HTTP 206 Range"| Core
  Core <-->|"independent HTTP contracts"| Engines
  Core -->|"local Wi-Fi (zero WAN)"| Web
  Core -->|"resumable pack fetch"| Android
  Core -->|"resumable pack fetch"| IOS
```

---

## Quickstart (Florence 6.6 MB demo)

Install [Go 1.27.4](https://go.dev/doc/devel/release#go1.27.4), [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5), and `curl` on Linux. From the repository root:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
scripts/demo.sh
./talus serve
```

Visit `http://127.0.0.1:8090` in a browser with WebGL 2. `scripts/demo.sh` downloads a 6.6 MB Florence OpenStreetMap sample and verifies its recorded SHA-256 (pass a local archive path to skip downloading). `bun run build` prepares the local MapLibre/PMTiles browser assets via Turborepo and embeds them directly into the `./talus` binary. Once provisioned, the binary and `library/` directory operate completely offline.

### Run with Docker Compose

With the [Docker Compose v5.8.1 plugin](https://github.com/docker/compose/releases/tag/v5.8.1), run `docker compose up --build` after importing the sample to serve the same library in hardened read-only containers:

- Compose mounts the library read-only and binds to loopback (`127.0.0.1:8090`) by default.
- Container UID `65532` requires read access to archive files and traverse (`+x`) access to parent directories.
- For a trusted LAN, set `TALUS_BIND` to the server's LAN IP before starting Compose, or pass `-listen LAN_IP:8090` to `./talus serve`.
- The public library viewer has no user accounts; run Talus on a trusted local network, cabin/vehicle Wi-Fi, VPN, or behind an authenticated TLS proxy.

---

## Import, verify, and package trip packs

```sh
./talus import -title 'My region' \
  -source https://publisher.example/dataset \
  -license ODbL-1.0 -attribution '© OpenStreetMap contributors' \
  path/to/region.pmtiles

./talus verify
```

- Create an empty `library` directory before serving if starting without an import (a missing directory reports HTTP `503` unavailable).
- Pass `-library /path/to/library` on CLI commands or set `TALUS_DATA` for `scripts/demo.sh` and Compose to target dedicated storage (such as an external SSD).
- Supply `-sha256` when a trusted publisher digest is known. `talus import` validates PMTiles v3 headers, section bounds, and declared WGS84 coverage (or GeoJSON `FeatureCollection` geometry), records provenance, and publishes atomically to `library/<sha256>/{archive.pmtiles,manifest.json}`.
- Repeat imports of identical bytes retain the first published metadata. `talus verify` reads complete files and checks SHA-256 digests and header bounds without decoding every tile.
- Keep published archives immutable. Transfer whole directories or stage incoming sets in a separate directory before promotion. Remove stale `.import-*` directories only after confirming no writer is running.
- Existing libraries and trip packs work as-is. If migrating an earlier checkout, rename any `FIELDLIBRARY_` environment variables to `TALUS_` and stop the older Compose project first.

### Portable trip packs & rig-to-device transfer

Package a regional PMTiles archive with an offline SQLite FTS5 + R-Tree place index (`search.sqlite`) and serve or resume it across devices:

```sh
# Serve an existing library and verified trip pack
./talus serve -library reference-data/pilot/library \
  -pack reference-data/pilot/leadville-trip

# On another machine or container, fetch with automatic HTTP Range resume and SHA-256 verification
./talus pack fetch -out leadville-trip http://RIG_IP:8090/trip-pack/manifest.json
./talus pack verify leadville-trip
./talus pack find leadville-trip 'Leadville'
```

See [Leadville trip pack and local search](docs/trip-pack.md) for the full Osmium POI extraction and `compose.pack.yaml` workflow.

---

## Companion services & Leadville field pilot

Set `TALUS_KIWIX_URL`, `TALUS_MARTIN_URL`, `TALUS_ROUTING_URL`, `TALUS_SEARCH_URL`, or `TALUS_ATLAS_URL` to browser-reachable HTTP(S) URLs to connect companion engines (such as [kiwix-serve](https://github.com/kiwix/kiwix-tools) for ZIM archives, [Martin](https://maplibre.org/martin/) for XYZ/TileJSON clients, or [Valhalla](https://github.com/valhalla/valhalla) for offline routing).

- `/api/library` publishes installed archives and configured service links.
- `/archives/{id}` serves raw PMTiles and GeoJSON with HTTP byte-range and conditional (`ETag`) support.
- Import WGS84 `.geojson` `FeatureCollection` overlays with the same `./talus import` command for independent toggling over any vector or raster basemap.

Follow the **[Leadville field pilot](docs/leadville-pilot.md)** and **[Leadville terrain & aerial recipe](docs/terrain.md)** to stand up a bounded Colorado corridor with Protomaps OSM, BLM ownership, USFS MVUM roads, USGS 3DEP hillshade, aerial orthoimagery, Martin, Kiwix, and Valhalla routing.

---

## Local development & OpenAPI contract

After installing workspace dependencies and importing a library, start the local developer loop:

```sh
bun run dev
```

Turborepo builds the embedded map assets and Go binary before serving Talus behind Portless at `http://talus.localhost:1355` (loopback-only, no root/hosts-file changes; Portless prints worktree-scoped URLs automatically). Run `bun run test:dev` to execute the end-to-end Portless proxy and bundled asset smoke test.

The server exposes `/health`, `/docs`, and `/openapi.json`. Export the identical OpenAPI 3.1 contract without starting a server:

```sh
./talus openapi
```

---

## Documentation & tracking

- **[Roadmap & live checklist](ROADMAP.md)** — canonical status across `FL-01`..`FL-11`, native apps, and hardware gates
- **[Session handoff](docs/handoff.md)** — latest verified commits, test receipts, and local data paths
- **[Product brief & offline trip acceptance test](docs/product.md)** — user workflow and Leadville field acceptance criteria
- **[Appliance stack & monorepo blueprint](docs/stack.md)** — Go, Bun/Turbo/Portless, Swift 6.4, and Kotlin 2.4 baselines
- **[Leadville pilot runbook](docs/leadville-pilot.md)** · **[Terrain & aerial rasters](docs/terrain.md)** · **[Trip packs & SQLite search](docs/trip-pack.md)**
- **[Architecture](docs/architecture.md)** · **[Prioritized backlog](docs/backlog.md)** · **[Field hardware & vehicle guide](docs/field-deployment.md)**
- **[Dataset catalog & sizing](docs/datasets.md)** · **[Upstream comparison](docs/upstream.md)**
- **Implementation plans**: [001 Offline reference](docs/plans/001-offline-reference.md) · [002 Resumable trip transfer](docs/plans/002-resumable-trip-transfer.md) · [003 Complete Leadville field workflow](docs/plans/003-complete-leadville-field-workflow.md)

## License

Talus is licensed under [Apache-2.0](LICENSE). Bundled browser libraries retain their upstream licenses (see `licenses/`). Dataset rights and attributions travel with each archive (`manifest.json`); the Florence demo contains OpenStreetMap data under ODbL-1.0 from Protomaps, and agency overlays/rasters carry their respective USGS, USDA, BLM, and USFS terms.
