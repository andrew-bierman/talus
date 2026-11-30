# Talus

Self-hosted maps and trip packs for offline overlanding. Keep regional map archives and search data on your own storage, explore over local Wi-Fi, and take a verified pack when you leave the rig. Compatible clients can read the JSON inventory and HTTP byte-range endpoints.

## Try the reference deployment

Install Go 1.27.4, Bun 1.4.5, and curl on Linux. From the repository root:

    bun install --frozen-lockfile --ignore-scripts
    bun run build
    scripts/demo.sh
    ./talus serve

Visit http://127.0.0.1:8090 in a browser with WebGL 2. The demo downloads a 6.6 MB Florence sample and checks its recorded SHA-256. Pass a downloaded archive to the script to skip the download. The build embeds the web UI and its assets in the Go binary. Once provisioned, the binary and library suffice for offline operation.

With the [Docker Compose v5.8.1 plugin](https://github.com/docker/compose/releases/tag/v5.8.1), run **docker compose up --build** after importing the sample to serve the same library in Compose. Compose mounts the library read-only and listens on loopback. Container UID 65532 needs read access to the archives and traverse access to their directories. For a trusted LAN, set TALUS_BIND to the server's LAN IP before starting Compose, or pass **-listen LAN_IP:8090** to the native runner. Clients visit that IP on port 8090. This reference has no user accounts. Keep it on a trusted network or behind an authenticated TLS proxy.

## Import and verify

    ./talus import -title 'My region' \
      -source https://publisher.example/dataset \
      -license ODbL-1.0 -attribution '© OpenStreetMap contributors' \
      path/to/region.pmtiles
    ./talus verify

Create an empty library directory before serving if you are starting without an import. A missing directory is reported as unavailable. Use **-library /path/to/library** on all commands for separate storage. The demo script and Compose accept TALUS_DATA. Supply **-sha256** when a trusted digest is available. Import validates the PMTiles v3 header, section bounds, and declared coverage, records provenance, and publishes the directory by atomic rename. A repeat import of identical bytes retains the first published metadata. Verification reads each complete file and checks its digest and header coverage. It does not decode every tile.

Each library entry is stored as **library/&lt;sha256&gt;/{archive.pmtiles,manifest.json}**. Transfer whole directories to preserve a collection. Verify incoming archives in a separate staging library before promotion. Interrupted writers can leave hidden .import-* directories. Remove them after confirming that the writer has stopped. Move a corrupt directory aside before reimporting from a trusted source. The server assumes a trusted local library, POSIX ownership, and a filesystem with atomic rename. Keep published archives immutable.

Existing libraries and trip packs work with Talus as-is. For an earlier checkout, change any FIELDLIBRARY_ configuration prefix to TALUS_. Stop the earlier Compose project before starting Talus on the same ports.

## Existing services

Set TALUS_KIWIX_URL, TALUS_MARTIN_URL, TALUS_ROUTING_URL, TALUS_SEARCH_URL, or TALUS_ATLAS_URL to browser-reachable HTTP(S) URLs. They appear as links. You can serve a local ZIM with [kiwix-serve](https://github.com/kiwix/kiwix-tools) and link it from the library. The reference does not proxy those APIs or validate their availability. **/api/library** publishes inventory and configured links. **/archives/{id}** accepts byte-range and conditional requests. Standard XYZ clients can use [Martin](https://maplibre.org/martin/) with compatible archives.

The explorer previews individual vector or raster basemaps with independently toggleable GeoJSON overlays. Import a small WGS84 FeatureCollection using the same import command with a .geojson file. Integrated routing/search controls, browser import, acquisition jobs, and automated fleet deployment are backlog items.

[Run the Leadville pilot](docs/leadville-pilot.md) for an actual Colorado map, agency overlays, Martin XYZ tiles, Kiwix, and optional Valhalla routing.

## Local development

After installing dependencies and importing the demo library, run **bun run dev**. Turborepo prepares the map assets and builds Talus before starting it behind Portless at http://talus.localhost:1355. Use the URL printed by Portless for linked worktrees. Set TALUS_DATA to use a different library directory. The developer proxy accepts loopback connections only and does not require a system trust or hosts-file change. Appliance installs use the native or Compose commands above.

## Developer API

The running server exposes **/health**, **/docs**, and **/openapi.json**. Export the same OpenAPI contract without a running server with **./talus openapi**. See the [stack blueprint](docs/stack.md) for workspace conventions and the native client integration sequence.

## Research and development

- [Product brief and offline trip acceptance test](docs/product.md)
- [Leadville trip pack and local search](docs/trip-pack.md)

- [Upstream comparison](docs/upstream.md)
- [Dataset catalog and sizing](docs/datasets.md)
- [Field hardware, synchronization and automotive](docs/field-deployment.md)
- [Architecture and roadmap](docs/architecture.md)
- [Prioritized backlog](docs/backlog.md)
- [Implementation plan](docs/plans/001-offline-reference.md)

Talus uses Apache-2.0. Browser dependencies retain their original licenses. Dataset rights travel with the archive. The Florence demo contains OpenStreetMap data under ODbL and is downloaded from Protomaps.
