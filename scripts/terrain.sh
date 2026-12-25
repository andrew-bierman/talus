#!/bin/sh
set -eu

case "${1:-}" in
  -h|--help)
    echo "usage: $0 [output-directory [previous-output-directory]]"
    exit 0
    ;;
esac
if [ "$#" -gt 2 ]; then
  echo "usage: $0 [output-directory [previous-output-directory]]" >&2
  exit 2
fi
output=${1:-reference-data/pilot/rasters}
inputs=${2:-}
if [ -e "$output" ] || [ -L "$output" ]; then
  echo "Raster output already exists: $output" >&2
  exit 1
fi

required_tools="gdalwarp gdaldem gdal_translate gdaladdo gdalinfo jq pmtiles sha256sum"
if [ -z "$inputs" ]; then
  required_tools="$required_tools curl"
fi
missing_tools=""
for tool in $required_tools; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing_tools="${missing_tools:+$missing_tools }$tool"
  fi
done
if [ -n "$missing_tools" ]; then
  echo "Missing required raster preparation tools on PATH: $missing_tools" >&2
  echo "Install GDAL CLI utilities, jq, curl, and go-pmtiles (see docs/terrain.md) and retry." >&2
  exit 1
fi

# The pilot crosses neither a one-degree DEM boundary nor a UTM zone boundary.
bounds='-106.55 39.13 -106.14 39.40'
dem=https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n40w107/USGS_1_n40w107.tif
imagery=https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer
zoom13=19.109257071294063
zoom12=38.21851414258813

mkdir -p "$(dirname "$output")"
stage=$(mktemp -d "$(dirname "$output")/.terrain-XXXXXX")
trap 'rm -r -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
export GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR GDAL_HTTP_TIMEOUT=30 PROJ_NETWORK=OFF
export CPL_TMPDIR="$stage" TMPDIR="$stage"

if [ -n "$inputs" ]; then
  # Rebuild from retained crops without contacting upstream.
  cp "$inputs/elevation-30m.tif" "$inputs/aerial-z13.tif" "$inputs/source.txt" \
    "$inputs/dem-headers.txt" "$inputs/imagery-service.json" "$stage/"
else
  {
    date -u '+Retrieved %Y-%m-%dT%H:%M:%SZ'
    printf 'USGS 3DEP 1 arc-second elevation: %s\n' "$dem"
    printf 'USGS Imagery Only: %s\n' "$imagery"
    printf 'WGS 84 bounds (west south east north): %s\n' "$bounds"
  } > "$stage/source.txt"
  curl --fail --silent --show-error --head --connect-timeout 10 --max-time 30 \
    "$dem" > "$stage/dem-headers.txt"
  curl --fail --silent --show-error --connect-timeout 10 --max-time 30 --max-filesize 1048576 \
    "$imagery?f=pjson" > "$stage/imagery-service.json"
  jq -e '.tileInfo.spatialReference.latestWkid == 3857 and .tileInfo.rows == 256 and .tileInfo.cols == 256' \
    "$stage/imagery-service.json" >/dev/null

  # Only the intersecting TIFF blocks are fetched by GDAL HTTP range reads.
  # Split the four coordinates into gdalwarp's west/south/east/north arguments.
  # shellcheck disable=SC2086
  gdalwarp -te $bounds -te_srs EPSG:4326 -t_srs EPSG:32613 -tr 30 30 -r bilinear \
    -ot Float32 -co COMPRESS=DEFLATE -co PREDICTOR=3 \
    "/vsicurl/$dem" "$stage/elevation-30m.tif"

  cat > "$stage/imagery.xml" <<'XML'
<GDAL_WMS>
  <Service name="TMS">
    <ServerUrl>https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}</ServerUrl>
  </Service>
  <DataWindow>
    <UpperLeftX>-20037508.342789244</UpperLeftX>
    <UpperLeftY>20037508.342789244</UpperLeftY>
    <LowerRightX>20037508.342789244</LowerRightX>
    <LowerRightY>-20037508.342789244</LowerRightY>
    <TileLevel>13</TileLevel>
    <TileCountX>1</TileCountX>
    <TileCountY>1</TileCountY>
    <YOrigin>top</YOrigin>
  </DataWindow>
  <Projection>EPSG:3857</Projection>
  <BlockSizeX>256</BlockSizeX>
  <BlockSizeY>256</BlockSizeY>
  <BandsCount>3</BandsCount>
  <MaxConnections>4</MaxConnections>
  <Timeout>20</Timeout>
</GDAL_WMS>
XML
  # Read at the cache's native zoom. The crop intersects 90 z13 source tiles.
  # shellcheck disable=SC2086
  gdalwarp -te $bounds -te_srs EPSG:4326 -t_srs EPSG:3857 -tr "$zoom13" "$zoom13" \
    -r bilinear -co COMPRESS=DEFLATE "$stage/imagery.xml" "$stage/aerial-z13.tif"
fi

verify_raster() {
  gdalinfo -json -stats "$1" > "$stage/raster-info.json"
  if ! jq -e "$2" "$stage/raster-info.json" >/dev/null; then
    echo "Unexpected Leadville raster properties: $1" >&2
    exit 1
  fi
  rm "$stage/raster-info.json"
}
verify_raster "$stage/elevation-30m.tif" '.size == [1194,981] and (.bands | length) == 1 and
  (.bands[0] | .type == "Float32" and .minimum > 2500 and .maximum > 4000 and
  (.metadata[""].STATISTICS_VALID_PERCENT | tonumber) == 100)'
verify_raster "$stage/aerial-z13.tif" '(.bands | length) == 3 and
  all(.bands[]; .type == "Byte" and .maximum > .minimum and .mean > 0)'

gdaldem hillshade -multidirectional -compute_edges "$stage/elevation-30m.tif" "$stage/hillshade.tif"
# The MBTiles creation CRS is Web Mercator. Pin the top zoom to the desired
# display resolution and add only the bounded levels used for regional preview.
# shellcheck disable=SC2086
gdalwarp -te $bounds -te_srs EPSG:4326 -t_srs EPSG:3857 -tr "$zoom12" "$zoom12" -r bilinear \
  -of MBTiles -co 'NAME=Leadville hillshade' -co TILE_FORMAT=PNG \
  "$stage/hillshade.tif" "$stage/hillshade.mbtiles"
gdal_translate -of MBTiles -co 'NAME=Leadville aerial imagery' -co TILE_FORMAT=JPEG -co QUALITY=85 \
  "$stage/aerial-z13.tif" "$stage/aerial.mbtiles"
gdaladdo -r average "$stage/hillshade.mbtiles" 2 4 8
gdaladdo -r average "$stage/aerial.mbtiles" 2 4 8 16

for layer in hillshade aerial; do
  pmtiles convert "$stage/$layer.mbtiles" "$stage/$layer.pmtiles" --tmpdir="$stage"
  pmtiles verify "$stage/$layer.pmtiles"
done

(
  cd "$stage"
  sha256sum elevation-30m.tif aerial-z13.tif hillshade.pmtiles aerial.pmtiles > SHA256SUMS
)
rm -f "$stage"/imagery.xml "$stage"/hillshade.tif "$stage"/*.mbtiles "$stage"/*.aux.xml
# Commit the finished directory without replacing an existing run.
mv -T --no-clobber "$stage" "$output"
if [ -d "$stage" ]; then
  echo "Raster output already exists: $output" >&2
  exit 1
fi
trap - EXIT
