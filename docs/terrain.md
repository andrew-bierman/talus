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
