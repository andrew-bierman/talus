#!/bin/sh
# Offline checks for scripts/naip.sh against a retained NAIP crop:
# reproducible rebuild, no-clobber, and rejection of a non-RGB crop.
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <prepared-naip-directory>" >&2
  exit 2
fi
inputs=$1
recipe=$(dirname "$0")/naip.sh

missing_tools=""
for tool in gdalbuildvrt gdalwarp gdal_translate gdaladdo gdalinfo jq pmtiles sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    missing_tools="${missing_tools:+$missing_tools }$tool"
  fi
done
if [ -n "$missing_tools" ]; then
  echo "Missing required NAIP verification tools on PATH: $missing_tools" >&2
  exit 1
fi

for fixture in naip-z17.tif source.txt stac-items.json SHA256SUMS; do
  if [ ! -f "$inputs/$fixture" ]; then
    echo "Prepared NAIP directory '$inputs' is missing $fixture; run scripts/naip.sh first" >&2
    exit 1
  fi
done
if grep -q -E 'sig=|token' "$inputs/source.txt" "$inputs/stac-items.json"; then
  echo "A signed URL or token was retained in the NAIP output" >&2
  exit 1
fi
jq -e 'length > 0 and all(.[]; .year >= 2023 and .epsg == 26913 and .gsd <= 0.6)' \
  "$inputs/stac-items.json" >/dev/null

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 524288 52 "$repo_root")
export TMPDIR="$tmp_base"
scratch=$(mktemp -d "$tmp_base/.naip-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

"$recipe" "$scratch/rebuilt" "$inputs"
(cd "$scratch/rebuilt" && sha256sum -c SHA256SUMS)
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"
jq -e '.schemaVersion == 1 and .dataset == "leadville-naip" and (.source.itemIds | length > 0) and (.artifacts["naip.pmtiles"].sha256 | test("^[0-9a-f]{64}$"))
  and (.vintage | has("acquisitionYear") and has("captureDates")) and (.vintage.captureDates | length > 0)
  and .datum.sourceCrs == "EPSG:26913" and .datum.outputCrs == "EPSG:3857"
  and (.rights.naip | length > 0)
  and (.inputBytes.sourceItems > 0) and (.inputBytes.sourceItemIds | length > 0)' \
  "$scratch/rebuilt/provenance.json" >/dev/null
if [ -f "$inputs/provenance.json" ]; then
  cmp "$inputs/provenance.json" "$scratch/rebuilt/provenance.json"
fi

if "$recipe" "$scratch/rebuilt" "$inputs" 2>/dev/null; then
  echo "An existing output directory was accepted" >&2
  exit 1
fi
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"

mkdir "$scratch/invalid"
cp "$inputs/source.txt" "$inputs/stac-items.json" "$scratch/invalid/"
gdal_translate -q -b 1 "$inputs/naip-z17.tif" "$scratch/invalid/naip-z17.tif"
if "$recipe" "$scratch/rejected" "$scratch/invalid" 2>/dev/null; then
  echo "A single-band crop was accepted as RGB imagery" >&2
  exit 1
fi
test ! -e "$scratch/rejected"
test -z "$(find "$scratch" -mindepth 1 -maxdepth 1 -name '.naip-*' -print -quit)"
echo "naip.test.sh: rebuild, no-clobber and invalid-crop checks passed"
