# Leadville terrain and aerial imagery

The recipe produces two off-grid raster maps covering the Leadville pilot rectangle, roughly 106.55°W to 106.14°W and 39.13°N to 39.40°N. Each appears as a selectable map in Talus. The preparation directory also retains the cropped elevation and aerial pixels used to create the display maps.

## Prepare

Use GDAL with GTiff, WMS/TMS and raster MBTiles drivers, go-pmtiles, curl, jq and GNU coreutils on Linux. The pilot used GDAL 3.6.2 and go-pmtiles 1.31.2. Run from the repository root with access to the two USGS sources. Use a fresh output directory for each acquisition. [GDAL raster MBTiles driver](https://gdal.org/en/stable/drivers/raster/mbtiles.html) · [go-pmtiles 1.31.2](https://github.com/protomaps/go-pmtiles/releases/tag/v1.31.2)

```sh
scripts/terrain.sh reference-data/pilot/rasters
(cd reference-data/pilot/rasters && sha256sum -c SHA256SUMS)
```

The DEM is the USGS 3DEP 1 arc-second `n40w107` staged GeoTIFF. GDAL reads intersecting blocks with HTTP ranges and warps the crop to 30 m pixels in UTM zone 13N with Float32 elevations in meters (NAVD88). GDAL produces the shaded relief in projected meters before warping it to Web Mercator. The aerial recipe crops a bounded zoom-13 window from the USGS Imagery Only service through GDAL's TMS driver. It uses at most four concurrent tile requests and generates lower zooms locally.

The two upstream endpoints are mutable. The recipe records retrieval time, bounds, source URLs, elevation object headers and imagery service metadata. Keep the two cropped GeoTIFFs, source records and checksum file in preparation storage. Rebuild from the retained crops with the same tools using a fresh output directory.

```sh
scripts/terrain.sh reference-data/pilot/rasters-rebuilt reference-data/pilot/rasters
diff reference-data/pilot/rasters/SHA256SUMS reference-data/pilot/rasters-rebuilt/SHA256SUMS
```

## Import

Use the same library directory as the rest of the Leadville pilot. Add both archives and verify the library. The display hillshade contains shaded relief. Use the retained Float32 GeoTIFF for elevations and profiles in GIS tools.

```sh
rasters=reference-data/pilot/rasters
library=reference-data/pilot/library

./talus import -library "$library" -title 'Leadville hillshade' \
  -source https://www.usgs.gov/3d-elevation-program/about-3dep-products-services \
  -attribution 'U.S. Geological Survey · 3D Elevation Program' \
  -license 'Public domain' "$rasters/hillshade.pmtiles"

./talus import -library "$library" -title 'Leadville aerial imagery' \
  -source https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer \
  -attribution 'USDA, USGS The National Map: Orthoimagery' \
  -license 'See publisher metadata' "$rasters/aerial.pmtiles"

./talus verify -library "$library"
```

3DEP products are public domain. USGS describes the contiguous U.S. imagery cache as primarily USDA NAIP and reports 2017–2021 as its source range. Other imagery can fill coverage gaps. The service metadata gives no per-tile capture year or rights record for the Leadville crop. Keep its source and credit attached and use this as a local imagery preview. Confirm the component source and rights before redistributing a regional imagery pack. [USGS 3DEP specifications](https://pubs.usgs.gov/tm/11b9/tm11B9.pdf) · [USGS Imagery Only service metadata](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer)

## Measured pilot

Acquired on November 29, 2026, Mountain Time. The staged DEM object reported a November 12, 2026 modification date. The measured transfer counts exclude protocol overhead and the small metadata response.

| Output | Size | Coverage |
| --- | ---: | --- |
| `elevation-30m.tif` | 2,725,881 bytes | 1,194 × 981 pixels, 30 m spacing |
| `aerial-z13.tif` | 12,304,113 bytes | 2,388 × 2,032 pixels, about 15 m ground spacing |
| `hillshade.pmtiles` | 1,224,847 bytes | 52 PNG tiles, zoom 9–12 |
| `aerial.pmtiles` | 1,599,529 bytes | 142 JPEG tiles, zoom 9–13 |

GDAL fetched 9,221,226 elevation bytes in four range responses from a 52,617,344-byte object. The 90 cached aerial tiles transferred 1,818,977 bytes. The archives add 2,824,376 bytes to a library. The source crops and metadata bring the complete preparation directory to about 18 MB. Retain additional space during preparation for the intermediate MBTiles and hillshade TIFF.

Both archives passed `pmtiles verify` and Talus import and verification in an independent library. Talus returned HTTP 206 and the correct PMTiles headers for both. A PMTiles client read a 256 × 256 tile over HTTP from each archive and identified the expected grayscale PNG and RGB JPEG encodings. A rebuild with container networking disabled reproduced the four file hashes. A Byte RGB substitution for the Float32 DEM failed validation and left no output directory. The 30 m hillshade and zoom-13 aerial archive support broad terrain and vegetation interpretation. Higher apparent zoom in a viewer can only enlarge the prepared pixels.

Run `scripts/terrain.test.sh reference-data/pilot/rasters` with the preparation tools to repeat the checksum, existing-output and invalid-input checks. The test uses the retained crop and can run with networking disabled.

## NAIP sample

The aerial layer above comes from the USGS imagery cache, which mixes vintages and has no capture date per tile. `scripts/naip.sh` adds a bounded sample of true USDA NAIP with a known capture date. It covers downtown Leadville and the Mineral Belt Trail edge, from 106.315°W to 106.270°W and 39.235°N to 39.265°N. The recipe queries the Microsoft Planetary Computer NAIP STAC collection and keeps the newest year covering the window. It reads only the intersecting blocks of the source Cloud Optimized GeoTIFFs and writes a zoom-17 RGB crop and a z12–z17 JPEG PMTiles archive. The short-lived Planetary Computer access token is never written to the output. [Planetary Computer NAIP](https://planetarycomputer.microsoft.com/dataset/naip) · [USDA NAIP](https://www.fsa.usda.gov/resources/programs/naip)

```sh
scripts/naip.sh reference-data/pilot/naip
scripts/naip.test.sh reference-data/pilot/naip   # offline rebuild, no-clobber and invalid-crop checks

./talus import -library "$library" -title 'Leadville NAIP 2023' -role imagery -vintage 2023-09-07 \
  -source https://planetarycomputer.microsoft.com/api/stac/v1/collections/naip \
  -attribution 'USDA FPAC Business Center · National Agriculture Imagery Program' \
  -license 'Public domain' reference-data/pilot/naip/naip.pmtiles
```

GDAL's MBTiles writer drops custom metadata, so pass `-vintage` at import. Talus then reports `vintage: 2023-09-07` and `role: imagery` in `/api/library`.

| Property | Value |
| --- | --- |
| Vintage | 2023 NAIP. Four quarter quads (`m_3910646_se/sw`, `m_3910654_ne/nw`), all captured September 7, 2023. Published January 4, 2024. |
| Source datum | NAD83 / UTM zone 13N (EPSG:26913), 0.3 m ground sample distance, 4 bands (RGB plus near infrared). The recipe keeps RGB only. |
| Output datum | WGS 84 / Pseudo-Mercator (EPSG:3857), 1.194 m pixels (zoom 17), 4,194 × 3,611 pixels |
| Rights | NAIP is public domain (USDA). Credit USDA FPAC Business Center. Planetary Computer only hosts the copy and adds no license terms. |
| `naip-z17.tif` | 34,120,991 bytes |
| `naip.pmtiles` | 7,147,050 bytes, 383 JPEG tiles, zoom 12–17 |

## Measured preparation cost

Both recipes ran on December 20, 2026, under `scripts/prep-metrics.sh` inside the `ghcr.io/osgeo/gdal:ubuntu-small-3.10.3` image (plus jq, curl and go-pmtiles 1.31.2), limited to 3 CPUs. The host was shared, with a load average near 20, so wall times are upper bounds. Network bytes are counted on the container interface and include TLS and HTTP overhead. Peak memory is the cgroup's anonymous memory, which excludes page cache. Peak scratch is the largest sampled size of the working directory, including outputs.

| Recipe | Wall time | Network received | Peak memory | Peak scratch | Output |
| --- | ---: | ---: | ---: | ---: | ---: |
| `scripts/terrain.sh` (3DEP hillshade + USGS aerial) | 86.1 s | 11,751,988 B | 53.8 MiB | 34.5 MiB | 17.9 MB directory |
| `scripts/naip.sh` (2023 NAIP, about 13 km²) | 153.6 s | 194,103,434 B | 301.5 MiB | 87.2 MiB | 41.3 MB directory |

The 3DEP rerun reproduced the November 29 file sizes and its own hashes across two independent runs. Both `scripts/terrain.test.sh` and `scripts/naip.test.sh` passed with container networking disabled. After import, `talus verify` passed for both archives. Talus answered a `Range` request for the NAIP archive with HTTP 206, and a PMTiles client read the zoom-17 tile at 26836/49975 (downtown Leadville) as a 256 × 256 RGB JPEG.

NAIP costs about 15 MB of input per km² at this resolution, so a pilot-wide (about 1,050 km²) zoom-17 NAIP layer would need roughly 15 GB of input and, at the measured density, about 550 MB of PMTiles. Keep NAIP to bounded areas of interest and use the 15 m cache for the full rectangle.

## Regional search trial

`scripts/photon-region.sh` filters the Photon USA JSON dump to Colorado, imports it with Photon 1.3.0, and probes ten Leadville-area queries against a loopback server. The dump and the database stay under `~/.cache/talus-pilot-data/` and are not committed. The run on December 20, 2026 used `scripts/prep-metrics.sh` with a 2 GB JVM heap. Network received is null because the container had no counted interface; the recipe does not fetch anything after the dump is on disk. Peak memory is cgroup anonymous memory. Peak scratch is the working directory, including the imported database.

| Item | Value |
| --- | ---: |
| Dump | `photon-dump-usa-1.0-latest.jsonl.zst`, 5,176,208,789 bytes |
| Photon | 1.3.0, jar 98,219,380 bytes |
| Colorado places | 749,790 |
| Filtered JSON | 1,560,432,990 bytes |
| Import | 197.8 s |
| Database | 220,291,804 bytes |
| Wall time | 491.6 s |
| Peak memory | 2,247,086,080 bytes (2.09 GiB) |
| Peak scratch | 2,609,980,803 bytes (2.43 GiB) |
| Exit | 0 |

Each probe is biased to Leadville (`lat=39.2508`, `lon=-106.2925`, `limit=3`). Cold is the first request. Warm median is the middle of the next five. Every top hit is the place that was asked for, including the typo `Leadvile`.

| Query | Cold | Warm median | Top hit |
| --- | ---: | ---: | --- |
| Leadville | 513 ms | 71 ms | Leadville |
| Mount Elbert | 124 ms | 59 ms | Mount Elbert |
| Turquoise Lake | 119 ms | 81 ms | Turquoise Lake |
| Mineral Belt Trail | 51 ms | 51 ms | Mineral Belt Trail |
| Independence Pass | 119 ms | 26 ms | Independence Pass |
| Tennessee Pass | 46 ms | 26 ms | Tennessee Pass |
| Twin Lakes | 32 ms | 26 ms | Twin Lakes |
| Harrison Avenue | 56 ms | 23 ms | Harrison Avenue |
| Leadvile | 22 ms | 22 ms | Leadville |
| Ouray | 60 ms | 19 ms | Ouray |

Photon place data is OpenStreetMap, licensed ODbL. Credit OpenStreetMap contributors. A statewide Photon database of this size is a home-rig search index, not a phone pack.

### Talus FTS5 baseline

On 2026-12-20, `scripts/regional-search-baseline.sh` kept named OSM nodes whose key was `amenity`, `tourism`, `leisure`, `place`, `shop`, `natural`, or `information`. That run is the table below. Each sample includes process start. The host load average was about 20, so 45 s is an upper bound for the build.

The script now keeps named nodes, ways, and relations whose key is in `TALUS_FTS5_KEYS`: those seven classes, plus `water` and `highway`. Ways and relations become points from the Photon centroid. `scripts/prepare-region.sh` and `scripts/leadville-trip-pack.sh` still export named nodes in the seven classes. Osmium point export cannot represent a way, and widening the trip pack would change the CI pack. The Overpass fallback in `prepare-region.sh` stays narrower: it requires a name, limits `natural` to a subset of values, and also requests `waterway=waterfall`.

`scripts/regional-search-baseline.test.sh` requires a row named exactly Leadville, Ouray (`place=village` way), Turquoise Lake (`water=reservoir` way), Mineral Belt Trail, Harrison Avenue, and Buena Vista (`place=town` relation). It still drops an empty name and a `railway=station` node. The statewide count below was not re-run after this filter change.

`talus pack find` uses `bm25` and does not correct typos, so `Leadvile` still returns nothing. In the Colorado subset the relation named Ouray is `place=county` and the village is a way. Both match the new filter. Photon ranks the village first because the probe passes a Leadville lat/lon. FTS5 has no location bias, so the county can rank above the village.

| Item | Value |
| --- | ---: |
| Places kept | 23,515 |
| GeoJSON | 3,467,802 bytes |
| `talus pack build` | 45.0 s |
| `search.sqlite` | 3,903,488 bytes |
| Exit | 0 |

| Query | Cold | Warm median | Top hit |
| --- | ---: | ---: | --- |
| Leadville | 30 ms | 8 ms | Leadville Junction |
| Mount Elbert | 8 ms | 9 ms | Mount Elbert |
| Turquoise Lake | 7 ms | 10 ms | none |
| Mineral Belt Trail | 8 ms | 7 ms | none |
| Independence Pass | 11 ms | 8 ms | Independence Pass Viewpoint |
| Tennessee Pass | 7 ms | 10 ms | Tennessee Pass |
| Twin Lakes | 8 ms | 7 ms | Twin Lakes |
| Harrison Avenue | 9 ms | 9 ms | none |
| Leadvile | 6 ms | 10 ms | none |
| Ouray | 7 ms | 6 ms | Mount Ouray |

That node-only index has no row named exactly Leadville, Turquoise Lake, Mineral Belt Trail, Harrison Avenue, or Ouray. In the Colorado subset those features were not named nodes in the seven classes:

- Leadville the town is a relation (`place=town`). A node named Leadville is `railway=station`, which this filter drops.
- Ouray the village is a way (`place=village`). The relation named Ouray is `place=county`.
- Turquoise Lake is a way (`water=reservoir`).
- Mineral Belt Trail and Harrison Avenue are ways tagged `highway`.

Photon stores those ways and relations and the probe passes a Leadville lat/lon, so the asked-for place ranks first, including the typo `Leadvile`. FTS5 orders with `bm25` and does not correct typos. Mount Elbert, Tennessee Pass, and Twin Lakes are kept nodes and come back as the top hit. Independence Pass comes back as Independence Pass Viewpoint.

These clocks are not a speed ranking against Photon. Photon warm time is an HTTP request to a running server. The FTS5 time starts a `talus` process for every sample.

Verifying basemap, imagery, terrain, knowledge, search, and routing from a second physical device on a WAN-disconnected LAN is still the field gate in [field-deployment.md](field-deployment.md).
