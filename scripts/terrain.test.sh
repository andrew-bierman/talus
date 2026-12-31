#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <prepared-raster-directory>" >&2
  exit 2
fi
inputs=$1
recipe=$(dirname "$0")/terrain.sh

missing_tools=""
for tool in gdalwarp gdaldem gdal_translate gdaladdo gdalinfo jq pmtiles sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing_tools="${missing_tools:+$missing_tools }$tool"
  fi
done
if [ -n "$missing_tools" ]; then
  echo "Missing required raster verification tools on PATH: $missing_tools" >&2
  echo "Install GDAL CLI utilities, jq, and go-pmtiles (see docs/terrain.md) and retry." >&2
  exit 1
fi

if [ ! -d "$inputs" ]; then
  echo "Prepared raster directory not found: $inputs" >&2
  echo "Generate Leadville raster fixtures first with: sh scripts/terrain.sh $inputs" >&2
  exit 1
fi

missing_fixtures=""
for fixture in elevation-30m.tif aerial-z13.tif source.txt dem-headers.txt imagery-service.json SHA256SUMS; do
  if [ ! -f "$inputs/$fixture" ]; then
    missing_fixtures="${missing_fixtures:+$missing_fixtures }$fixture"
  fi
done
if [ -n "$missing_fixtures" ]; then
  echo "Prepared raster directory '$inputs' is missing required fixture(s): $missing_fixtures" >&2
  echo "Rebuild fixtures with: sh scripts/terrain.sh <output-directory>" >&2
  exit 1
fi

# Respect TMPDIR (defaulting to disk-backed cache) so scratch files never spill into /tmp.
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 524288 52 "$repo_root")
export TMPDIR="$tmp_base"
scratch=$(mktemp -d "$tmp_base/.terrain-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

"$recipe" "$scratch/rebuilt" "$inputs"
(
  cd "$scratch/rebuilt"
  sha256sum -c SHA256SUMS
)
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"
jq -e '.schemaVersion == 1 and .dataset == "leadville-terrain" and .sources.imageryWkid == 3857 and (.artifacts | length == 4)
  and (.vintage | has("demLastModified") and has("demCaptureDate") and has("imageryCaptureDate"))
  and .datum.elevationCrs == "EPSG:32613" and .datum.elevationVerticalDatum == "NAVD88"
  and .datum.outputCrs == "EPSG:3857"
  and (.rights.dem | length > 0) and (.rights.imagery | length > 0)
  and (.inputBytes | has("demDeclared") and has("imageryDeclared"))' \
  "$scratch/rebuilt/provenance.json" >/dev/null
if [ -f "$inputs/provenance.json" ]; then
  cmp "$inputs/provenance.json" "$scratch/rebuilt/provenance.json"
fi

if "$recipe" "$scratch/rebuilt" "$inputs"; then
  echo "An existing output directory was accepted" >&2
  exit 1
fi
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"

mkdir "$scratch/invalid"
cp "$inputs/aerial-z13.tif" "$inputs/source.txt" "$inputs/dem-headers.txt" \
  "$inputs/imagery-service.json" "$scratch/invalid/"
cp "$inputs/aerial-z13.tif" "$scratch/invalid/elevation-30m.tif"
if "$recipe" "$scratch/rejected" "$scratch/invalid"; then
  echo "An RGB image was accepted as a Float32 elevation model" >&2
  exit 1
fi
test ! -e "$scratch/rejected"
test -z "$(find "$scratch" -mindepth 1 -maxdepth 1 -name '.terrain-*' -print -quit)"
