#!/bin/sh
# Bounded USDA NAIP sample around downtown Leadville for the Colorado pilot.
#
# Usage: scripts/naip.sh [output-directory [previous-output-directory]]
#
# Queries the Microsoft Planetary Computer NAIP STAC collection, selects the
# newest acquisition year covering the window, reads only the intersecting
# blocks of the source Cloud Optimized GeoTIFFs over HTTP ranges, and writes a
# zoom-17 RGB crop plus a z12-z17 JPEG PMTiles archive. With a previous output
# directory it rebuilds from the retained crop without contacting upstream.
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
output=${1:-reference-data/pilot/naip}
inputs=${2:-}
if [ -e "$output" ] || [ -L "$output" ]; then
  echo "NAIP output already exists: $output" >&2
  exit 1
fi

required_tools="gdalbuildvrt gdalwarp gdal_translate gdaladdo gdalinfo jq pmtiles sha256sum"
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
  echo "Missing required NAIP preparation tools on PATH: $missing_tools" >&2
  echo "Install GDAL CLI utilities, jq, curl, and go-pmtiles (see docs/terrain.md) and retry." >&2
  exit 1
fi

# Downtown Leadville and the Mineral Belt Trail edge, inside the pilot rectangle.
bounds='-106.315 39.235 -106.270 39.265'
bbox_json='[-106.315,39.235,-106.270,39.265]'
stac=https://planetarycomputer.microsoft.com/api/stac/v1
sas=https://planetarycomputer.microsoft.com/api/sas/v1/token/naip
zoom17=1.1943285668550503

mkdir -p "$(dirname "$output")"
stage=$(mktemp -d "$(dirname "$output")/.naip-XXXXXX")
trap 'rm -r -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
export GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR GDAL_HTTP_TIMEOUT=30 GDAL_HTTP_MAX_RETRY=3 PROJ_NETWORK=OFF
export CPL_TMPDIR="$stage" TMPDIR="$stage"

if [ -n "$inputs" ]; then
  cp "$inputs/naip-z17.tif" "$inputs/source.txt" "$inputs/stac-items.json" "$stage/"
else
  curl --fail --silent --show-error --connect-timeout 10 --max-time 60 --max-filesize 4194304 \
    -X POST "$stac/search" -H 'content-type: application/json' \
    -d "{\"collections\":[\"naip\"],\"bbox\":$bbox_json,\"limit\":100}" > "$stage/search.json"
  # Keep only the newest year; every selected item must share one CRS.
  jq '[.features[] | {id, datetime: .properties.datetime, year: .properties["naip:year"],
      state: .properties["naip:state"], epsg: .properties["proj:epsg"], gsd: .properties.gsd,
      bbox, href: .assets.image.href}]
    | (map(.year) | max) as $y | map(select(.year == $y)) | sort_by(.id)' \
    "$stage/search.json" > "$stage/stac-items.json"
  rm "$stage/search.json"
  jq -e 'length > 0 and (map(.epsg) | unique | length) == 1 and
    all(.[]; .href | startswith("https://naipeuwest.blob.core.windows.net/"))' \
    "$stage/stac-items.json" >/dev/null
  {
    date -u '+Retrieved %Y-%m-%dT%H:%M:%SZ'
    printf 'USDA NAIP via Microsoft Planetary Computer STAC: %s/collections/naip\n' "$stac"
    printf 'WGS 84 bounds (west south east north): %s\n' "$bounds"
    jq -r '"Acquisition year: \(.[0].year); source CRS EPSG:\(.[0].epsg); source GSD \(.[0].gsd) m"' \
      "$stage/stac-items.json"
    jq -r '.[] | "Item \(.id) captured \(.datetime)"' "$stage/stac-items.json"
  } > "$stage/source.txt"

  # The SAS token is short-lived and never written to the output directory.
  token=$(curl --fail --silent --show-error --connect-timeout 10 --max-time 30 "$sas" | jq -er .token)
  jq -r --arg t "$token" '.[] | "/vsicurl/\(.href)?\($t)"' "$stage/stac-items.json" > "$stage/inputs.txt"
  # Bands 1-3 are red, green and blue; band 4 is near infrared.
  gdalbuildvrt -q -b 1 -b 2 -b 3 -input_file_list "$stage/inputs.txt" "$stage/naip.vrt"
  # shellcheck disable=SC2086
  gdalwarp -q -te $bounds -te_srs EPSG:4326 -t_srs EPSG:3857 -tr "$zoom17" "$zoom17" \
    -r average -co COMPRESS=DEFLATE -co PREDICTOR=2 -co TILED=YES \
    "$stage/naip.vrt" "$stage/naip-z17.tif"
  rm "$stage/naip.vrt" "$stage/inputs.txt"
  unset token
fi

gdalinfo -json -stats "$stage/naip-z17.tif" > "$stage/raster-info.json"
if ! jq -e '(.bands | length) == 3 and .size[0] > 3000 and .size[1] > 3000 and
  all(.bands[]; .type == "Byte" and .maximum > .minimum and .mean > 0)' \
  "$stage/raster-info.json" >/dev/null; then
  echo "Unexpected Leadville NAIP raster properties" >&2
  exit 1
fi
rm "$stage/raster-info.json"

gdal_translate -q -of MBTiles -co 'NAME=Leadville NAIP' -co TILE_FORMAT=JPEG -co QUALITY=85 \
  "$stage/naip-z17.tif" "$stage/naip.mbtiles"
gdaladdo -q -r average "$stage/naip.mbtiles" 2 4 8 16 32
pmtiles convert "$stage/naip.mbtiles" "$stage/naip.pmtiles" --tmpdir="$stage"
pmtiles verify "$stage/naip.pmtiles"

(
  cd "$stage"
  sha256sum naip-z17.tif naip.pmtiles > SHA256SUMS
)
rm -f "$stage"/*.mbtiles "$stage"/*.aux.xml
mv -T --no-clobber "$stage" "$output"
if [ -d "$stage" ]; then
  echo "NAIP output already exists: $output" >&2
  exit 1
fi
trap - EXIT
