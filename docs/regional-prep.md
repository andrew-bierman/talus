# Global, regional and statewide overlanding dataset preparation

[`scripts/prepare-region.sh`](../scripts/prepare-region.sh) replaces single-town hardcoded scripts with a parameterized global, regional, and statewide builder across all four hemispheres (`-180 <= west < east <= 180`, `-85 <= south < north <= 85`). Given one of the 7 built-in presets or any custom WGS84 bounding box (also triggerable live from the web UI via `POST /api/operator/regions/acquire` for boxes up to `6° × 6°`), it:

1. Extracts a **Protomaps OpenStreetMap vector basemap** (`basemap.pmtiles`, `z0–z14` MVT) anywhere on Earth.
2. When the bounding box intersects US coverage (CONUS, Alaska, Hawaii, Puerto Rico/USVI) and `--no-us-overlays` is not set, acquires intersecting **BLM Surface Management Agency (SMA)** public-land ownership and **USFS Motor Vehicle Use Map (MVUM)** motorized route designations, normalizes state and federal agency codes (including Utah SITLA `ST -> STATE`), clips statewide dissolved National SMA MultiPolygons to the target corridor, and compiles vector `.pmtiles` via Tippecanoe (`blm.pmtiles`, `mvum.pmtiles`). Outside the US, US federal land overlays are skipped cleanly with clear progress logs.
3. For US regions, mosaics intersecting `1° × 1°` **USGS 3DEP Float32 DEM** tiles into multidirectional shaded relief (`hillshade.pmtiles`), `20 m` (`~65 ft`) vector topographic contours with `100 m` index lines (`contours.pmtiles`), and optional **USGS National Map orthoimagery** (`aerial.pmtiles`, `z9–z13` JPEG). Outside US 3DEP coverage (or with `--no-us-overlays`), automatically fetches public global **AWS Mapzen Terrarium** elevation tiles (`z7–z11`, decoding `(R*256 + G + B/256) - 32768` into an IEEE Float32 GeoTIFF DEM) to produce global `hillshade.pmtiles` and `20 m` `contours.pmtiles` anywhere on Earth.
4. Extracts named **OpenStreetMap POIs** (towns, trailheads, campgrounds, arches, passes, peaks, viewpoints, fuel, water) anywhere worldwide into a portable **SQLite FTS5 + R-Tree trip pack** (`trip-pack/{manifest.json,map.pmtiles,search.sqlite}`), optionally crops a padded Osmium routing extract (`--with-routing-pbf`), and publishes a verified Talus `library/` and versioned `collection.json`.

Offline MapLibre symbol text labels (`Noto Sans Regular` and `Noto Sans Medium` SDF `.pbf` stacks across `0-255`, `256-511`, and `8192-8447`) are generated deterministically during `bun run assets` (`291,154 B` / `284.3 KiB` total across both weights) and embedded directly into the `talus` binary under `ui/vendor/glyphs/`.

---

## Reproducible commands

```bash
# List all built-in catalog presets as JSON:
bash scripts/prepare-region.sh --list-presets

# Prepare Moab & Canyonlands Rim, UT (all 6 map layers + trip pack + padded routing PBF):
bash scripts/prepare-region.sh \
  --region moab-se-utah \
  --with-routing-pbf \
  --out .local-tmp/pilot/moab

# Prepare the multi-county San Juan Mountains & Alpine Loop corridor, CO:
bash scripts/prepare-region.sh \
  --region san-juans-alpine-loop \
  --with-routing-pbf \
  --out .local-tmp/pilot/san-juans

# Faster low-bandwidth run omitting USGS z13 aerial orthoimagery:
bash scripts/prepare-region.sh \
  --region leadville-central-rockies \
  --skip-aerial \
  --out .local-tmp/pilot/leadville-wide

# Custom arbitrary bounding box anywhere on Earth (west,south,east,north in WGS84):
bash scripts/prepare-region.sh \
  --region custom \
  --id chamonix-mont-blanc \
  --bbox 6.70,45.80,7.05,46.05 \
  --title "Chamonix-Mont-Blanc, FR" \
  --out .local-tmp/pilot/chamonix

# Built-in non-US Southern/Eastern Hemisphere preset (auto-skips US federal stages):
bash scripts/prepare-region.sh \
  --region queenstown-southern-alps-nz \
  --out .local-tmp/pilot/queenstown-nz

# Offline CLI, bounds, no-clobber, peak-scratch, and packaging self-test:
bash scripts/prepare-region.sh --self-test
```

### Toolchain resolution and state/national agency handling

- **Required**: Go `1.27.4`, Bun `1.4.5`, Python 3, `curl`, `jq`, and `pmtiles` (`go-pmtiles`).
- **Vector `.pmtiles` overlays & contours**: Uses Felt `tippecanoe` (`-l land`, `-l mvum`, `-l contours` with `--clip-bounding-box` and clean `-n "<Region> (<layer>)"` metadata titles) when installed on `PATH` or inside `TALUS_GIS_CONTAINER` (`talus-regional-tools:local` / `talus-raster-tools:latest`). Falls back to `ogr2ogr -f MBTiles` + `pmtiles convert`, and finally to `.geojson` for small sub-32 MiB extracts.
- **Colorado vs. Utah / National BLM SMA**: Colorado regions query `BLM_Colorado_Surface_Management_Agency` parcel polygons (`200`-ID batches). Utah and multi-state regions query `BLM_Natl_SMA_Cached_without_PriUnk` (`3`-ID adaptive batches with automatic halving on transfer limits), normalize agency codes (`BLM`, `USFS`, `NPS`, `USFWS`, `USBR`, `STATE` including Utah `ST`/`SITLA`, `TRIBAL`, `LOCAL`, `PRIVATE`), synthesize human-readable `ADMIN_UNIT_NAME` labels when statewide dissolved rows omit unit names, and clip/explode statewide MultiPolygons to the target bounding box via `ogr2ogr -clipsrc -explodecollections`. Stage 2 delegates ArcGIS retrieval to `scripts/lib/arcgis-acquire.py`, which checks `Content-Length`, rejects ArcGIS HTTP `200` `{"error": ...}` and `exceededTransferLimit=true` responses, verifies every expected object ID is present before atomic GeoJSON emission, and records completeness fields (`verifiedComplete: true`) in `overlay-counts.json`.
- **Offline script verification**: `bash scripts/prepare-region.test.sh` runs deterministic loopback fault-injection tests for ArcGIS bisection, silent BLM/MVUM object-ID truncation, HTTP `200` error payloads, and short HTTP bodies alongside offline `naip.sh`/`terrain.sh` `provenance.json` receipt validation.
- **POI `search.sqlite` & routing PBF**: Auto-discovers `.local-tmp/pilot/inputs/colorado.osm.pbf` for Colorado regions and `.local-tmp/pilot/inputs/utah.osm.pbf` for Utah regions (or accepts `--osm-pbf <path>`), extracting all named `place`, `natural` (including Utah `arch`, `cliff`, `rock`, `peak`, `saddle`, `spring`), `tourism`, `amenity`, `shop`, `leisure`, and `information` nodes via Osmium. When no local PBF is present, queries Overpass API with automatic mirror failover.

---

## Built-in region presets & three-region comparison

| Preset ID | Coverage (`west,south,east,north`) | Key Backcountry Corridors |
| --- | --- | --- |
| `leadville-central-rockies` | `-106.65,38.80,-105.95,39.55` | Leadville, Twin Lakes, Buena Vista, Mosquito Pass, Weston Pass, Breckenridge |
| `san-juans-alpine-loop` | `-107.95,37.75,-107.25,38.15` | Ouray, Silverton, Telluride, Lake City, Engineer Pass, Cinnamon Pass, Imogene Pass |
| `moab-se-utah` | `-109.95,38.30,-109.15,38.90` | Moab, Canyonlands White Rim, Shafer Trail, Arches, Fins & Things, La Sal Mountains |
| `colorado-statewide` | `-109.06,36.99,-102.04,41.00` | Full state of Colorado (`~269,837 km²`) |
| `utah-statewide` | `-114.05,36.99,-109.04,42.00` | Full state of Utah (`~219,887 km²`) |
| `olympic-peninsula-wa` | `-124.30,47.60,-123.30,48.20` | Olympic National Park, Hoh Rainforest, Olympic NF, Sol Duc, Obstruction Point |
| `queenstown-southern-alps-nz` | `168.35,-45.25,169.10,-44.80` | Queenstown, Wanaka, Remarkables, Skippers Canyon, Macetown 4WD Track, Wakatipu Basin |

### Measured three-region comparison (Colorado & Utah proof runs)

| Metric | Leadville Pilot, CO ([`leadville-pilot.md`](leadville-pilot.md), [`terrain.md`](terrain.md)) | San Juan Mountains & Alpine Loop, CO (`san-juans-alpine-loop`) | Moab & Canyonlands Rim, UT (`moab-se-utah`) |
| --- | --- | --- | --- |
| **Bounding box** | `-106.55,39.13,-106.14,39.40` | `-107.95,37.75,-107.25,38.15` | `-109.95,38.30,-109.15,38.90` |
| **Elevation span** | `~2,800–4,401 m` (`9,200–14,440 ft`, Mt. Elbert) | `~2,200–4,360 m` (`7,200–14,300 ft`) | `~1,190–3,880 m` (`3,900–12,721 ft`, Colorado River to La Sal Mtns) |
| **Vector basemap (`z0–z14`)** | `2,920,747 B` (`2.92 MB`, `491` tiles) | `4,062,262 B` (`4.06 MB`, `1,089` tiles) | `7,062,819 B` (`7.06 MB`, `1,850` tiles) |
| **BLM land management** | `14,193,498 B` raw GeoJSON (`2,246` features) | `2,896,885 B` vector `.pmtiles` (`3,652` polygons) | `683,541 B` vector `.pmtiles` (`233` clipped parcels from `28.87 MB` UT SMA) |
| **USFS MVUM roads** | `631,714 B` raw GeoJSON (`101` routes) | `572,304 B` vector `.pmtiles` (`140` routes) | `455,877 B` vector `.pmtiles` (`148` Manti-La Sal NF routes) |
| **USGS 3DEP hillshade (`z9–z12`)** | `1,224,847 B` (`1.22 MB`, `52` PNG tiles) | `3,251,099 B` (`3.25 MB`, `91` PNG tiles) | `5,056,715 B` (`5.06 MB`, `143` PNG tiles) |
| **20 m vector contours (`z9–z14`)** | — *(introduced in regional pipeline)* | `14,550,123 B` (`14.55 MB`, `4,815` polylines) | `13,666,285 B` (`13.67 MB`, `6,394` polylines) |
| **USGS orthoimagery (`z9–z13`)** | `1,599,529 B` (`1.60 MB`, `142` JPEG tiles) | `4,039,631 B` (`4.04 MB`, `312` JPEG tiles) | `6,263,377 B` (`6.26 MB`, `504` JPEG tiles) |
| **Indexed offline places (`search.sqlite`)** | `133` places (`69,632 B` SQLite) | `501` places (`139,264 B` SQLite) | `1,493` places (`294,912 B` SQLite) |
| **Portable trip pack total** | `2,991,341 B` (`2.99 MB`) | `4,201,526 B` (`4.20 MB`) | `7,357,731 B` (`7.36 MB`) |
| **Staged collection total** | `~20.74 MB` (`5` layers + pack) | `33,578,767 B` (`33.58 MB`, `6` layers + pack) | `40,551,613 B` (`40.55 MB`, `6` layers + pack) |
| **Elapsed build wall time** | Manual multi-script pilot | `88.37 s` (`88,368 ms`) | `206.69 s` (`206,694 ms`) |

---

## Measured out-of-state proof run: `moab-se-utah` (2026-12-10)

Executed into `.local-tmp/pilot/moab` (outside Git) covering Grand and San Juan Counties, Utah (`-109.95,38.30,-109.15,38.90`: Moab, Arches National Park, Canyonlands Island in the Sky / White Rim / Shafer Trail, Fins & Things, Hell's Revenge, and the Manti-La Sal National Forest alpine loop):

### Produced artifacts (`moab-se-utah@2026.12.10`)

| Artifact | Role / Layer | Feature / Tile Count | Output Size | Verification Notes |
| --- | --- | --- | --- | --- |
| `basemap.pmtiles` | `basemap` (MVT) | `1,850` tile entries (`z0–z14`) | `7,062,819 B` (`7.06 MB`) | Protomaps Planetiler `0.10.2` extract; verified via `pmtiles verify` and `talus verify`. |
| `blm.pmtiles` | `land-management` (`-l land`) | `233` clipped polygons (`1,593` tiles, `z5–z14`) | `683,541 B` (`683.5 KB`) | Clipped & exploded from Utah's `5` statewide dissolved National SMA MultiPolygons (`28,865,967 B` raw -> **`42.2x` smaller**); normalizes BLM, NPS (Arches & Canyonlands), USFS (Manti-La Sal), Utah SITLA (`ST -> STATE`), and Private parcels. |
| `mvum.pmtiles` | `mvum` (`-l mvum`) | `148` USFS motorized routes (`226` tiles, `z7–z14`) | `455,877 B` (`455.9 KB`) | `Manti-La Sal National Forest` (`Moab Ranger District`) roads across the La Sal Mountains with seasonal dates and high-clearance designations preserved. |
| `hillshade.pmtiles` | `terrain` (PNG) | `143` tiles (`z9–z12`) | `5,056,715 B` (`5.06 MB`) | Multidirectional shaded relief from `USGS_1_n39w110.tif` (`30 m` Float32 DEM). |
| `contours.pmtiles` | `contours` (`-l contours`) | `6,394` polylines (`1,844` tiles, `z9–z14`) | `13,666,285 B` (`13.67 MB`) | `20 m` (`~65 ft`) contour lines with `100 m` index lines spanning canyon rims to `12,721 ft` La Sal summits. |
| `aerial.pmtiles` | `imagery` (JPEG) | `504` tiles (`z9–z13`) | `6,263,377 B` (`6.26 MB`) | Bounded USGS National Map slickrock and canyon orthoimagery (`QUALITY=85`). |
| `trip-pack/` (`map.pmtiles` + `search.sqlite`) | Portable mobile pack | `1,493` named places | `7,357,731 B` (`7.36 MB`) | `294,912 B` FTS5 + R-Tree SQLite index (`manifest.json` `1,102 B`); verified offline queries for `Moab`, `Landscape Arch`, `Navajo Arch`, `Partition Arch`, `Tunnel Arch`, and `Canyonlands National Park`. |
| `collection/` (`moab-se-utah@2026.12.10`) | Staged appliance bundle | `6` map layers + trip pack | `40,551,613 B` (`40.55 MB`) | Passed `./talus verify -library` and `./talus pack verify` with zero unavailable archives. |
| `routing/moab-se-utah.osm.pbf` | Padded Valhalla routing crop | `-110.03,38.22,-109.07,38.98` | `10,197,797 B` (`10.20 MB`) | Extracted via `--with-routing-pbf` from local `utah.osm.pbf` (`172,885,599 B`). |

### Moab stage timings & peak scratch (`prep-metrics.json`)

| Pipeline Stage | Elapsed Time | Primary Workload |
| --- | --- | --- |
| Stage 1 — Protomaps basemap extract | `4.00 s` (`4,002 ms`) | Remote HTTP range extraction (`1,850` tiles) + `pmtiles verify` |
| Stage 2 — BLM National SMA + Manti-La Sal MVUM | `98.14 s` (`98,137 ms`) | `28.87 MB` National SMA download, `ogr2ogr -clipsrc` (`233` parcels), `148` MVUM routes, Tippecanoe `v2.82.0` |
| Stage 3 — 3DEP hillshade, 20 m contours & z13 aerial | `81.50 s` (`81,501 ms`) | `n39w110` `/vsicurl/` DEM warp, `gdaldem`, `gdal_contour` (`6,394` lines), Tippecanoe, `504`-tile aerial WMS |
| Stage 4 — Osmium `utah.osm.pbf` POI + routing crop & Talus build | `23.05 s` (`~21.99 s` Osmium + `1,066 ms` Talus) | `164.8 MiB` `utah.osm.pbf` crop/export (`1,493` places) + padded routing PBF + SQLite FTS5/R-Tree + SHA-256 collection |
| **Total wall time** | **`206.69 s` (`206,694 ms`)** | **Measured peak scratch (`peakScratchBytes`)**: **`408,797,114 B` (`389.86 MiB`)**; transient GeoTIFFs/MBTiles/raw JSON cleaned on exit |

---

## Measured multi-county proof run: `san-juans-alpine-loop` (2026-11-30)

Executed into `.local-tmp/pilot/san-juans` (outside Git) spanning Ouray, San Juan, San Miguel, Hinsdale, and La Plata Counties, Colorado (`-107.95,37.75,-107.25,38.15`, mosaicking two USGS 3DEP tiles `USGS_1_n38w108.tif` and `USGS_1_n39w108.tif`):

| Artifact | Role / Layer | Feature / Tile Count | Output Size | Notes |
| --- | --- | --- | --- | --- |
| `basemap.pmtiles` | `basemap` (MVT) | `1,089` tiles (`z0–z14`) | `4,062,262 B` (`4.06 MB`) | Extracted from `20261130.pmtiles` in `41` HTTP range requests (`3.20 s`). |
| `blm.pmtiles` | `land-management` (`-l land`) | `3,652` agency polygons | `2,896,885 B` (`2.90 MB`) | Tippecanoe `--coalesce-densest-as-needed --clip-bounding-box` (**~7.9x smaller per feature** than Leadville's `14.19 MB` raw GeoJSON). |
| `mvum.pmtiles` | `mvum` (`-l mvum`) | `140` USFS motorized routes | `572,304 B` (`572 KB`) | Preserves `id`, `name`, `seasonal`, `passengervehicle`, `highclearancevehicle`, `fourwd_gt50inches`, and open-date attributes. |
| `hillshade.pmtiles` | `terrain` (PNG) | `91` tiles | `3,251,099 B` (`3.25 MB`) | Seamless mosaic across `n38w108` + `n39w108` multidirectional 3DEP hillshade. |
| `contours.pmtiles` | `contours` (`-l contours`) | `4,815` polylines (`20 m` / `65 ft`) | `14,550,123 B` (`14.55 MB`) | `z9–z14` vector contours across `2,200–4,360 m` (`7,200–14,300 ft`) relief with `100 m` index flags. |
| `aerial.pmtiles` | `imagery` (JPEG) | `312` tiles (`z9–z13`) | `4,039,631 B` (`4.04 MB`) | Bounded USGS National Map orthoimagery (`--skip-aerial` omits this layer). |
| `trip-pack/` (`map.pmtiles` + `search.sqlite`) | Portable mobile pack | `501` named places | `4,201,526 B` (`4.20 MB`) | `139,264 B` FTS5 + R-Tree SQLite index; verified queries for `Ouray`, `Silverton`, `Telluride`, `Imogene Pass`, and `Engineer Pass`. |
| `collection/` (`san-juans-alpine-loop@2026.12.01`) | Staged appliance bundle | `6` map layers + trip pack | `33,578,767 B` (`33.58 MB`) | Total wall time **`88.37 s`** (`3.20 s` S1, `18.45 s` S2, `58.36 s` S3, `8.36 s` S4); peak scratch `~350 MiB`. |

---

## Multi-region Valhalla routing across Colorado and Utah

A single Valhalla container ([`compose.pilot.yaml`](../compose.pilot.yaml) `--profile routing`) can serve offline turn-by-turn routing across **Leadville**, **San Juan Mountains & Alpine Loop**, and **Moab & Canyonlands Rim** simultaneously by merging padded regional PBF extracts (or full state Geofabrik extracts) with `osmium merge` before running `valhalla_build_tiles`.

### 1. Acquire Colorado & Utah Geofabrik extracts (preparation workstation)

```bash
mkdir -p .local-tmp/pilot/inputs .local-tmp/pilot/routing-western-3region/crops

curl -fL -o .local-tmp/pilot/inputs/colorado.osm.pbf \
  https://download.geofabrik.de/north-america/us/colorado-latest.osm.pbf
curl -fL -o .local-tmp/pilot/inputs/utah.osm.pbf \
  https://download.geofabrik.de/north-america/us/utah-latest.osm.pbf
```

### 2. Crop padded regional corridors and merge with `osmium merge`

Pad each region's bounding box by `0.08°` (`~7–9 km`, matching `prepare-region.sh --with-routing-pbf`) so boundary-adjacent trailheads and highway approaches stay connected, then merge into one ID-sorted PBF:

```bash
# Run natively if osmium-tool is installed, or via talus-regional-tools:local:
osmium extract --overwrite --bbox=-106.73,38.72,-105.87,39.63 \
  .local-tmp/pilot/inputs/colorado.osm.pbf \
  -o .local-tmp/pilot/routing-western-3region/crops/leadville.osm.pbf

osmium extract --overwrite --bbox=-108.03,37.67,-107.17,38.23 \
  .local-tmp/pilot/inputs/colorado.osm.pbf \
  -o .local-tmp/pilot/routing-western-3region/crops/san-juans.osm.pbf

osmium extract --overwrite --bbox=-110.03,38.22,-109.07,38.98 \
  .local-tmp/pilot/inputs/utah.osm.pbf \
  -o .local-tmp/pilot/routing-western-3region/crops/moab-se-utah.osm.pbf

osmium merge --overwrite \
  .local-tmp/pilot/routing-western-3region/crops/leadville.osm.pbf \
  .local-tmp/pilot/routing-western-3region/crops/san-juans.osm.pbf \
  .local-tmp/pilot/routing-western-3region/crops/moab-se-utah.osm.pbf \
  -o .local-tmp/pilot/routing-western-3region/western-corridors.osm.pbf

rm -rf .local-tmp/pilot/routing-western-3region/crops
```

> **Full interstate highway continuity option:** To route continuous interstate/highway approaches *between* Leadville, Ouray, and Moab (e.g., I-70 across Grand Junction into US-191 South), merge the two full state PBFs directly (`osmium merge --overwrite colorado.osm.pbf utah.osm.pbf -o colorado-utah.osm.pbf`) using the exact `valhalla_build_tiles` step below.

### 3. Build the unified offline Valhalla tile graph (`--network none`)

Note that `ghcr.io/valhalla/valhalla-scripted` sets a custom `valhalla.sh` entrypoint; override `--entrypoint /bin/bash` when running `valhalla_build_config`, `valhalla_build_tiles`, and `valhalla_build_extract` offline:

```bash
docker run --rm --network none --entrypoint /bin/bash -u "$(id -u):$(id -g)" \
  -v "$PWD/.local-tmp/pilot/routing-western-3region:/custom_files" \
  ghcr.io/valhalla/valhalla-scripted:latest -c '
    set -eu
    valhalla_build_config \
      --mjolnir-tile-dir /custom_files/valhalla_tiles \
      --mjolnir-tile-extract /custom_files/valhalla_tiles.tar \
      --mjolnir-timezone "" \
      --mjolnir-admin "" \
      --additional-data-elevation "" > /custom_files/valhalla.json
    valhalla_build_tiles -c /custom_files/valhalla.json -j 2 /custom_files/western-corridors.osm.pbf
    valhalla_build_extract -c /custom_files/valhalla.json -v
  '
```

Point `compose.pilot.yaml`'s `routing` volume (`/custom_files`) at `.local-tmp/pilot/routing-western-3region` (or copy `valhalla.json`, `valhalla_tiles/`, and `valhalla_tiles.tar` into `${TALUS_PILOT_DATA}/routing`) and set `TALUS_ROUTING_URL=http://127.0.0.1:8093/status`. Valhalla serves prebuilt tiles immediately on cold offline boot without rebuilding.

### Measured three-region Valhalla graph (`Leadville` + `San Juans` + `Moab`)

| Metric | Measured Value (2026-12-10, `--network none`) |
| --- | --- |
| Source Geofabrik extracts | `colorado.osm.pbf` (`389,833,711 B`) + `utah.osm.pbf` (`172,885,599 B`) |
| Merged 3-corridor PBF (`western-corridors.osm.pbf`) | `30,449,477 B` (`30.45 MB`) |
| Routable ways / way nodes | `32,334` ways / `924,818` nodes |
| Routing graph edges / nodes | `68,258` edges / `53,656` nodes (`852` L1 + `312` L0 shortcuts) |
| Indexed Valhalla tiles (`*.gph`) | `82` tiles across hierarchy levels `0`, `1`, and `2` (`0` duplicate warnings) |
| Packed graph extract (`valhalla_tiles.tar`) | `14,940,160 B` (`14.94 MB`) |
| Offline build wall time (`-j 2`, Valhalla `3.9.3`) | `9.86 s` |

As with single-region routing, Talus attaches an explicit `POST /api/route` disclaimer reminding operators that OpenStreetMap road geometry does **not** enforce seasonal USFS MVUM open dates, vehicle width/clearance classes, NPS backcountry permits (such as Canyonlands White Rim day-use/overnight permits), or emergency closures.

---

## Statewide scaling estimates (`colorado-statewide` & `utah-statewide`)

Replacing raw `.geojson` overlays with Tippecanoe vector `.pmtiles` removes the 32 MiB browser/memory cap that previously blocked statewide public-land and motorized-trail layers:

| Scope | BBox Area (approx.) | Vector Basemap (`z0–z14`) | BLM + MVUM Vector `.pmtiles` | 3DEP Hillshade + Contours (`z9–z13/14`) | `--skip-aerial` Total | Scratch Disk & RAM Budget |
| --- | --- | --- | --- | --- | --- | --- |
| Regional corridor (`san-juans-alpine-loop`) | `~2,700 km²` (`0.70° × 0.40°`) | `4.06 MB` (measured) | `3.47 MB` (measured) | `17.80 MB` (measured) | **`29.54 MB`** (`33.58 MB` w/ z13 aerial) | `~350 MiB` scratch, `< 512 MiB` RAM |
| Large multi-park corridor (`moab-se-utah`) | `~4,650 km²` (`0.80° × 0.60°`) | `7.06 MB` (measured) | `1.14 MB` (measured) | `18.72 MB` (measured) | **`34.29 MB`** (`40.55 MB` w/ z13 aerial) | `389.9 MiB` scratch (measured), `< 512 MiB` RAM |
| **`utah-statewide`** (`35` 3DEP `1° × 1°` tiles) | `~219,887 km²` | `~190–240 MB` | `~30–50 MB` (vs. `> 350 MB` raw GeoJSON) | `~650 MB–1.1 GB` (`--contour-interval 40` recommended) | **`~0.9–1.4 GB`** | `~6–8 GiB` scratch, `2–4 GiB` RAM |
| **`colorado-statewide`** (`28` 3DEP `1° × 1°` tiles) | `~269,837 km²` | `~260–330 MB` | `~55–85 MB` (vs. `> 600 MB` raw GeoJSON) | `~0.9–1.5 GB` (`--contour-interval 40` recommended) | **`~1.2–1.9 GB`** | `~8–12 GiB` scratch, `4 GiB` RAM |

For statewide preparation, pass `--skip-aerial` (keeping high-resolution `z13+` orthoimagery scoped to targeted backcountry corridors via `prepare-region.sh --region <corridor>`) and `--contour-interval 40` (`40 m` / `~131 ft`) to keep statewide contour archives compact on mobile storage.
