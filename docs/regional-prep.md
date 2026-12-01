# Regional and statewide overlanding dataset preparation

[`scripts/prepare-region.sh`](../scripts/prepare-region.sh) replaces single-town hardcoded scripts with a parameterized multi-region and statewide builder that extracts Protomaps OSM vector basemaps, compiles BLM public-lands and USFS MVUM overlays into vector `.pmtiles` via Tippecanoe (removing the 32 MiB GeoJSON overlay ceiling), mosaics multi-tile USGS 3DEP `1° × 1°` Float32 DEMs into multidirectional hillshade and vector topographic contours, indexes regional OSM POIs into `search.sqlite`, and packages a verified Talus library, trip pack, and versioned `collection.json`.

Offline MapLibre symbol text labels (`Noto Sans Regular` and `Noto Sans Medium` SDF `.pbf` stacks across `0-255`, `256-511`, and `8192-8447`) are generated deterministically during `bun run assets` (`291,154` bytes / `284.3 KiB` total across both weights) and embedded directly into the `talus` binary under `ui/vendor/glyphs/`.

## Reproducible commands

```bash
# List all built-in catalog presets as JSON:
bash scripts/prepare-region.sh --list-presets

# Prepare the multi-county San Juan Mountains & Alpine Loop corridor (Ouray / Silverton / Telluride):
bash scripts/prepare-region.sh \
  --region san-juans-alpine-loop \
  --out .local-tmp/pilot/san-juans

# Faster low-bandwidth run omitting USGS z13 aerial orthoimagery:
bash scripts/prepare-region.sh \
  --region moab-se-utah \
  --skip-aerial \
  --out .local-tmp/pilot/moab

# Custom arbitrary bounding box (west,south,east,north in WGS84):
bash scripts/prepare-region.sh \
  --region custom \
  --bbox -108.50,38.40,-108.10,38.70 \
  --title "Uncompahgre Plateau, CO" \
  --skip-aerial \
  --out .local-tmp/pilot/uncompahgre

# Offline CLI, bounds, no-clobber, and packaging self-test:
bash scripts/prepare-region.sh --self-test
```

### Toolchain resolution and fallbacks

- **Required**: Go `1.27.4`, Bun `1.4.5`, Python 3, `curl`, `jq`, and `pmtiles` (`go-pmtiles`).
- **Vector `.pmtiles` overlays & contours**: Uses Felt `tippecanoe` (`-l land`, `-l mvum`, `-l contours` with `--clip-bounding-box`) when installed on `PATH` or inside `TALUS_GIS_CONTAINER` (`talus-regional-tools:local` / `talus-raster-tools:latest`). Falls back to `ogr2ogr -f MBTiles` + `pmtiles convert`, and finally to `.geojson` for small sub-32 MiB extracts when neither vector tiler is present.
- **Terrain & imagery**: Uses `gdalwarp` (`/vsicurl/` HTTP range reads across all intersecting `USGS_1_nXXwYYY.tif` tiles), `gdaldem hillshade -multidirectional`, `gdal_contour -i 20` (enriched with `ele`, `elev_m`, `elev_ft`, `index`, `nth_line`, and `label`), `gdal_translate`, and `gdaladdo`.
- **POI `search.sqlite` index**: Uses `osmium extract` + `osmium tags-filter` + `osmium export` when a local Geofabrik `.osm.pbf` is passed via `--osm-pbf` (or present at `.local-tmp/pilot/inputs/colorado.osm.pbf`), falling back to Overpass API point extraction when no local PBF is supplied.

## Built-in region presets

| Preset ID | Coverage (`west,south,east,north`) | Key Backcountry Corridors |
| --- | --- | --- |
| `leadville-central-rockies` | `-106.65,38.80,-105.95,39.55` | Leadville, Twin Lakes, Buena Vista, Mosquito Pass, Weston Pass, Breckenridge |
| `san-juans-alpine-loop` | `-107.95,37.75,-107.25,38.15` | Ouray, Silverton, Telluride, Lake City, Engineer Pass, Cinnamon Pass, Imogene Pass |
| `moab-se-utah` | `-109.95,38.30,-109.15,38.90` | Moab, Canyonlands White Rim, Shafer Trail, Fins & Things, La Sal Mountains |
| `colorado-statewide` | `-109.06,36.99,-102.04,41.00` | Full state of Colorado (`~269,837 km²`) |
| `utah-statewide` | `-114.05,36.99,-109.04,42.00` | Full state of Utah (`~219,887 km²`) |

## Measured multi-county proof run: `san-juans-alpine-loop` (2026-11-30)

Executed into `.local-tmp/pilot/san-juans` (outside Git) spanning Ouray, San Juan, San Miguel, Hinsdale, and La Plata Counties (`-107.95,37.75,-107.25,38.15`, crossing the `38°N` boundary across two USGS 3DEP tiles `USGS_1_n38w108.tif` and `USGS_1_n39w108.tif`):

### Produced artifacts and compression vs. raw GeoJSON

| Artifact | Role / Layer | Feature / Tile Count | Output Size | Notes |
| --- | --- | --- | --- | --- |
| `basemap.pmtiles` | `basemap` (MVT) | `1,089` tiles (`z0–z14`) | `4,062,262 B` (`4.06 MB`) | Extracted from `20261130.pmtiles` in `41` HTTP range requests (`4.3 MB` transferred). |
| `blm.pmtiles` | `land-management` (`-l land`) | `3,652` agency polygons | `2,896,885 B` (`2.90 MB`) | Tippecanoe `--coalesce-densest-as-needed --clip-bounding-box` (**~7.9x smaller per feature** than Leadville's `14.19 MB` 2,246-polygon raw GeoJSON). |
| `mvum.pmtiles` | `mvum` (`-l mvum`) | `140` USFS motorized routes | `572,304 B` (`572 KB`) | Preserves `id`, `name`, `seasonal`, `passengervehicle`, `highclearancevehicle`, `fourwd_gt50inches`, and open-date attributes. |
| `hillshade.pmtiles` | `terrain` (PNG) | `91` tiles | `3,251,099 B` (`3.25 MB`) | Seamless mosaic across `n38w108` + `n39w108` multidirectional 3DEP hillshade. |
| `contours.pmtiles` | `contours` (`-l contours`) | `4,815` polylines (`20 m` / `65 ft`) | `14,550,123 B` (`14.55 MB`) | `z9–z14` vector contours across `2,200 m–4,360 m` (`7,200–14,300 ft`) relief with `100 m` index flags. |
| `aerial.pmtiles` | `imagery` (JPEG) | `312` tiles (`z9–z13`) | `4,039,631 B` (`4.04 MB`) | Bounded USGS National Map orthoimagery (`--skip-aerial` omits this layer). |
| `trip-pack/` (`map.pmtiles` + `search.sqlite`) | Portable mobile pack | `501` named places | `4,201,526 B` (`4.20 MB`) | `139,264 B` FTS5 + R-Tree SQLite index; verified queries for `Ouray`, `Silverton`, `Telluride`, `Imogene Pass`, and `Engineer Pass`. |
| `collection/` (`san-juans-alpine-loop@2026.12.01`) | Staged appliance bundle | `6` map layers + trip pack | `33,578,767 B` (`33.58 MB`) | Passed `talus verify` and `talus pack verify` with zero unavailable archives. |

### Stage timings (`prep-metrics.json`)

| Pipeline Stage | Elapsed Time | Primary Workload |
| --- | --- | --- |
| Stage 1 — Protomaps basemap extract | `3.20 s` (`3,199 ms`) | Remote HTTP range extraction (`403.9 tiles/s`) + `pmtiles verify` |
| Stage 2 — BLM + USFS MVUM vector `.pmtiles` | `18.45 s` (`18,453 ms`) | Paginated ArcGIS `objectIds` download (`3,652` + `140` features) + Tippecanoe `v2.82.0` |
| Stage 3 — 3DEP hillshade, 20 m contours & aerial | `58.36 s` (`58,356 ms`) | 2-tile `/vsicurl/` DEM warp, `gdaldem`, `gdal_contour`, Tippecanoe, and `312`-tile aerial WMS |
| Stage 4 — Osmium POI extract, library & pack build | `8.36 s` (`7,678 ms` Osmium + `682 ms` Talus) | `372 MiB` `colorado.osm.pbf` crop/export + SQLite FTS5/R-Tree + SHA-256 collection build |
| **Total wall time** | **`88.37 s` (`88,368 ms`)** | Peak container/process RSS `< 420 MiB`; transient `.mbtiles` & GeoTIFFs cleaned on exit |

## Statewide scaling estimates (`colorado-statewide` & `utah-statewide`)

Replacing raw `.geojson` overlays with Tippecanoe vector `.pmtiles` removes the 32 MiB browser/memory cap that previously blocked statewide public-land and motorized-trail layers:

| Scope | BBox Area (approx.) | Vector Basemap (`z0–z14`) | BLM + MVUM Vector `.pmtiles` | 3DEP Hillshade + Contours (`z9–z13/14`) | `--skip-aerial` Total | Scratch Disk & RAM Budget |
| --- | --- | --- | --- | --- | --- | --- |
| Regional corridor (`san-juans-alpine-loop`) | `~2,700 km²` (`0.70° × 0.40°`) | `4.1 MB` (measured) | `3.5 MB` (measured) | `17.8 MB` (measured) | **`~29.5 MB`** (`33.6 MB` w/ z13 aerial) | `~350 MiB` scratch, `< 512 MiB` RAM |
| Large multi-pass region (`leadville-central-rockies` / `moab-se-utah`) | `~5,000–6,200 km²` | `7–12 MB` | `5–9 MB` | `28–42 MB` | **`~45–65 MB`** | `~750 MiB` scratch, `< 1 GiB` RAM |
| **`utah-statewide`** (`35` 3DEP `1° × 1°` tiles) | `~219,887 km²` | `~190–240 MB` | `~35–55 MB` (vs. `> 350 MB` raw GeoJSON) | `~650 MB–1.1 GB` (`--contour-interval 40` recommended) | **`~0.9–1.4 GB`** | `~6–8 GiB` scratch, `2–4 GiB` RAM |
| **`colorado-statewide`** (`28` 3DEP `1° × 1°` tiles) | `~269,837 km²` | `~260–330 MB` | `~55–85 MB` (vs. `> 600 MB` raw GeoJSON) | `~0.9–1.5 GB` (`--contour-interval 40` recommended) | **`~1.2–1.9 GB`** | `~8–12 GiB` scratch, `4 GiB` RAM |

For statewide preparation, pass `--skip-aerial` (keeping high-resolution `z13+` orthoimagery scoped to targeted backcountry corridors via `prepare-region.sh --region <corridor>`) and `--contour-interval 40` (`40 m` / `~131 ft`) to keep statewide contour archives compact on mobile storage.
