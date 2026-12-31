# Leadville field pilot

The pilot covers a rectangle around Leadville, Colorado, from 106.55°W to 106.14°W and 39.13°N to 39.40°N. It demonstrates one managed configuration of upstream services. Operators with their own installations can use the core Compose file and set service URLs.

## Prepare and start

Build Talus as shown in the [README](../README.md). Install curl, jq, and [go-pmtiles](https://github.com/protomaps/go-pmtiles/releases/tag/v1.31.2) and place the pmtiles CLI on PATH. From the project root:

    scripts/leadville.sh
    docker compose -f compose.yaml -f compose.pilot.yaml up -d --build

The default [Protomaps build](https://build.protomaps.com/20261129.pmtiles) is dated. If it has rotated out, set PROTOMAPS_BUILD_URL to an available dated build. The script records the exact source for the installed archive. Use a fresh pilot directory for a new vintage. Set TALUS_PILOT_DATA to that same directory for Compose. Agency features are selected by intersection and may extend beyond the viewport. The recipe queries feature IDs and checks that every requested record was returned. It preserves agency attributes.

Open Talus at http://127.0.0.1:8090, Kiwix at http://127.0.0.1:8091, and the Martin catalog at http://127.0.0.1:8092/catalog. The default bind is loopback. Set TALUS_BIND to a trusted LAN IP and configure client-reachable TALUS_KIWIX_URL and TALUS_MARTIN_URL for LAN clients.

For routing, use [Osmium](https://docs.osmcode.org/osmium/latest/osmium-extract.html) to prepare a slightly wider graph from a [Colorado extract](https://download.geofabrik.de/north-america/us/colorado.html). Keep the source PBF at the preparation workstation.

    mkdir -p reference-data/pilot/routing
    osmium extract --bbox=-106.62,39.06,-106.08,39.47 colorado.osm.pbf       -o reference-data/pilot/routing/leadville.osm.pbf
    TALUS_ROUTING_URL=http://127.0.0.1:8093/status       docker compose -f compose.yaml -f compose.pilot.yaml --profile routing up -d

The Valhalla container builds the graph in the routing directory. The first boot does preparation work. Retain the generated graph for later offline boots. Its status and routing APIs run at port 8093. The profile leaves time-dependent routing, elevation and external administrative databases disabled for this local proof. Routing uses OpenStreetMap data and does not apply the displayed MVUM designations.

## Observed inputs and outputs

| Item | Observation |
| --- | --- |
| Leadville PMTiles | 2,920,747 bytes, 491 tile entries, max zoom 14. Upstream extractor reported 3.1 MB transferred in 47 requests, with a 2.47-second extract. |
| BLM surface management | 2,246 intersecting features, 14,193,498 bytes as compact GeoJSON. A single response had returned only 1,982 and flagged truncation. |
| USFS MVUM roads | 101 intersecting features, 631,714 bytes as compact GeoJSON. Includes vehicle categories and seasonal fields. |
| Wikivoyage English text snapshot | 272,495,142 bytes. Kiwix returned the Leadville article. |
| Colorado PBF | 389,833,711 bytes. The routing crop was approximately 3.4 MB. |
| Host serving snapshot | Docker reported 8 MiB for Talus, 38.73 MiB for Martin and 18.56 MiB for Kiwix during an early single-host smoke test. These are point measurements, without a concurrency workload or alternative hardware. |

BLM ownership and management fields describe land context. Consult agency travel maps and closure notices for legal access. MVUM is a dated source for Forest Service motor vehicle route designations. Its road geometry preview does not interpret seasonal legality or current closures. View the publisher links in the map and consult exact source terms before redistribution. The downloads remain outside Git.

## Verification and portability

The host built and ran the Compose stack. The isolated Chrome profile loaded the basemap, local MapLibre worker and both overlays while non-loopback HTTP traffic was blocked. The zoom and overlay controls were exercised. Martin exposed the Leadville source and TileJSON and returned a 20,473-byte vector tile. Valhalla returned a 32.297 km auto route from Leadville toward Twin Lakes. A first graph build with container networking disabled produced a 1.6 MB indexed graph with 11 tiles. An rsync copy of the three installed map artifacts passed verification in independent storage.

Terrain hillshade and aerial orthoimagery (`scripts/terrain.sh`, [terrain.md](terrain.md)), offline regional place search (`talus pack` + `/api/search`, [trip-pack.md](trip-pack.md)), reproducible hardware benchmarks (`scripts/benchmark.sh`, [benchmarks.md](benchmarks.md)), operator-managed collection staging/activation/rollback (`talus collection`, `/api/operator/*`), and an automated two-node WAN-blocked 6-service simulation (`scripts/field-acceptance.sh`, [field-acceptance-sim.md](field-acceptance-sim.md)) are now implemented and verified locally. The remaining hardware acceptance gate is running the full transfer and WAN-disconnected field verification across two physical hosts over local Wi-Fi with an uncached client device.

## Second-device LAN verification

To complete the physical second-device gate on [issue #2](https://github.com/andrew-bierman/talus/issues/2), bind the Leadville rig to its LAN IP (and point `TALUS_KIWIX_URL` / `TALUS_MARTIN_URL` at the same LAN IP rather than `127.0.0.1`), disconnect the LAN router from WAN, and run `scripts/lan-client-verify.sh` from the second physical device:

```sh
scripts/lan-client-verify.sh \
  --url http://<rig-lan-ip>:8090 \
  --output ~/.cache/talus-lan-receipt.json
```

The verifier probes `/health`, `/api/discovery`, `/api/capabilities` (`9/9` ready), `/api/library` plus HTTP `206` `PMTiles v3` header reads for basemap, terrain, and imagery, `/api/search` (cold + warm median latency), `/api/route` (distance, steps, elevation profile, and MVUM disclaimer), advertised Kiwix and Martin endpoints (rejecting accidental loopback URLs on remote LAN targets), and WAN disconnection. It prints a Markdown receipt ready to attach to the issue and writes the full JSON receipt when `--output` is supplied. Pass `--allow-wan` only for a connected dry-run.

### Verified run (2026-12-31, second physical host)

The verifier ran end to end from `macmini-andrew` (Darwin 27.3.0, arm64) against a Linux rig at `192.168.50.150:8095` over the real `192.168.50.0/24` LAN and passed `10/10` checks:

| Check | Result |
| --- | --- |
| `health` | ready (33.0 ms) |
| `discovery` | ok (2.1 ms) |
| `capabilities` | 9/9 ready (3.2 ms) |
| `library` | 4 archives, roles=basemap,imagery,mvum,terrain |
| `pmtiles_range` | 3 PMTiles layers verified through HTTP `206` `PMTiles v3` |
| `search` | 5 hits, top `Leadville` (cold 1.7 ms, warm 1.0 ms) |
| `routing` | 19.16 km, 5 steps, 89 elevation points, MVUM disclaimer present |
| `knowledge_kiwix` | HTTP 200 from the advertised Kiwix URL |
| `martin` | HTTP 200 from the advertised Martin `/health` |
| `wan_isolation` | WAN reachable, so the run used `--allow-wan` |

The rig carried the bounded Leadville sample imported with its recorded provenance: the Protomaps basemap (`20261129`), the 3DEP hillshade as `terrain` (DEM `Last-Modified` 2026-11-12), the NAIP crop as `imagery` (capture 2023-09-07), and the USFS MVUM overlay. Routing returned an elevation profile because that Valhalla graph was built with the SRTM tiles `N39W106` and `N39W107`; a graph built with `build_elevation: "False"` returns no profile and fails this check.

Two prerequisites are not automatic and were needed on the rig host:

- **Host firewall.** `ufw` defaults to `deny (incoming)`, so the rig port and the three companion ports must be opened for the client subnet, for example `ufw allow from 192.168.50.0/24 to any port 8095 proto tcp`.
- **Advertised URLs.** `TALUS_KIWIX_URL`, `TALUS_MARTIN_URL` and `TALUS_ROUTING_URL` must carry the rig's LAN IP. The verifier rejects a loopback URL on a remote target instead of silently passing.

**What is still open for issue #2.** The `wan_isolation` check above passed only through `--allow-wan`, which the verifier itself marks as *not a disconnected field sign-off*: the client uplink was connected to the WAN for the whole run. Closing the gate needs one run on a travel router whose WAN is physically disconnected, or an equivalently WAN-less client segment, so the receipt records `wanDisconnected: true` without the override.

## Provenance receipts and partial-download checks

- **BLM SMA & USFS MVUM completeness (`scripts/lib/arcgis-acquire.py`)**: Stage 2 of `scripts/prepare-region.sh` verifies every object ID returned by `returnIdsOnly=true`, rejects HTTP `200` ArcGIS `{"error": ...}` payloads, short `Content-Length` reads, and `exceededTransferLimit=true` truncations, bisects oversized batches automatically down to single-object retries, and refuses to write `land.geojson` or `mvum.geojson` if any expected object ID is missing. Verified counts (`blmExpectedIds`, `blmReceivedIds`, `mvumExpectedIds`, `mvumReceivedIds`, `verifiedComplete: true`) are written atomically to `overlay-counts.json`.
- **NAIP & terrain structured receipts (`scripts/naip.sh`, `scripts/terrain.sh`)**: Both scripts validate upstream provenance headers/metadata on fresh fetches and offline rebuilds (rejecting leaked SAS `sig=`/`token` values in NAIP metadata and non-`200` or validator-free `dem-headers.txt` in terrain runs) and emit a deterministic `provenance.json` alongside `SHA256SUMS` containing source URLs/validators, raster statistics, and SHA-256 digests + byte sizes for every published artifact.
- **Pre-departure verification checklist**:
  1. Verify offline script integrity before field prep: `bash scripts/prepare-region.test.sh` and `bash scripts/prepare-region.sh --self-test`.
  2. For retained Leadville rasters, confirm reproducible offline rebuilds and checksum receipts: `sh scripts/terrain.test.sh reference-data/pilot/rasters` and `sh scripts/naip.test.sh reference-data/pilot/naip`.
  3. Inspect `provenance.json` and `SHA256SUMS` in both raster directories (`sha256sum -c SHA256SUMS`) and verify `talus verify -library <library-dir>` reports zero digest drift.
  4. Disconnect WAN on the travel router, execute `scripts/lan-client-verify.sh` from a second physical device (iPhone, iPad, Android, or laptop), and attach the generated receipt to [issue #2](https://github.com/andrew-bierman/talus/issues/2).
