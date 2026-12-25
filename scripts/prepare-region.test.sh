#!/usr/bin/env bash
# Fast offline checks for scripts/prepare-region.sh. Bad options must be refused
# before any build or download, and a failing vector encoder must report failure
# so the caller keeps the GeoJSON layer. `--self-test` covers full synthetic runs.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
recipe="$script_dir/prepare-region.sh"
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base="$(talus_select_tmp_base 1048576 52 "$(dirname "$script_dir")")"
scratch="$(mktemp -d "$tmp_base/talus-region-test.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/bin" "$scratch/user"

fail() {
  echo "prepare-region.test.sh: $1" >&2
  exit 1
}

# An accepted bad option stops at the first of these instead of doing real work.
for tool in go bun curl docker; do
  printf '#!/bin/sh\nexit 97\n' > "$scratch/bin/$tool"
  chmod +x "$scratch/bin/$tool"
done

refuse() { # expected message, then prepare-region.sh arguments
  local want="$1" rc=0
  shift
  HOME="$scratch/user" PATH="$scratch/bin:$PATH" bash "$recipe" "$@" > "$scratch/log" 2>&1 || rc=$?
  [ "$rc" -eq 2 ] || fail "'$*' exited $rc, want 2"
  grep -Fq -- "$want" "$scratch/log" || fail "'$*' did not say '$want'"
}
for option in --region --id --bbox --out --title --osm-pbf --contour-interval; do
  refuse "$option needs a value" "$option"
done
for interval in 0 12.5 abc ""; do
  refuse "--contour-interval must be" --region moab-se-utah --synthetic --out "$scratch/out" --contour-interval "$interval"
done
refuse "--contour-interval must be" --region moab-se-utah --synthetic --out "$scratch/out" --contour-interval=0
refuse "--osm-pbf file not found" --region moab-se-utah --synthetic --out "$scratch/out" --osm-pbf "$scratch/missing.osm.pbf"
[ ! -e "$scratch/out" ] || fail "a refused option left an output directory"

# A source archive has no .git. The recipe must get past its worktree lookup,
# which used to exit 128 without a message, and reach the stubbed go build.
mkdir -p "$scratch/src/scripts" "$scratch/src/ui/vendor"
cp -R "$recipe" "$script_dir/lib" "$scratch/src/scripts/"
: > "$scratch/src/ui/vendor/maplibre-gl.mjs"
rc=0
HOME="$scratch/user" PATH="$scratch/bin:$PATH" TMPDIR="$tmp_base" GIT_CEILING_DIRECTORIES="$scratch" \
  bash "$scratch/src/scripts/prepare-region.sh" --region moab-se-utah --synthetic --out "$scratch/out" \
  > "$scratch/log" 2>&1 || rc=$?
[ "$rc" -eq 97 ] || fail "outside a git checkout the recipe exited $rc before its build step"

# Load the encoder from the recipe and call it the way the recipe does.
eval "$(sed -n -e '/^  encoder_failed() {$/,/^  }$/p' -e '/^  encode_vector_pmtiles() {$/,/^  }$/p' "$recipe")"
declare -F encode_vector_pmtiles >/dev/null || fail "encode_vector_pmtiles was not found in the recipe"
export WORK_TMP="$scratch" REGION_TITLE=Test BBOX=0,0,1,1 WEST=0 SOUTH=0 EAST=1 NORTH=1
VECTOR_ENCODER=none
available=""
broken=""
has_gis_tool() { [[ " $available " == *" $1 "* ]]; }
run_gis() {
  if [ "$1" = tippecanoe ]; then echo partial > "$scratch/layer.pmtiles"; fi
  if [ "$1" = "$broken" ]; then echo "$1 broke" >&2; return 1; fi
}
encode() { encode_vector_pmtiles "$scratch/in.geojson" "$scratch/layer.pmtiles" land 5 14 polygons 2> "$scratch/log"; }
for case in "tippecanoe:tippecanoe" "tippecanoe:pmtiles" "ogr2ogr pmtiles:ogr2ogr" "ogr2ogr pmtiles:pmtiles"; do
  available="${case%%:*}"
  broken="${case#*:}"
  if encode; then
    fail "a failing $broken with '$available' was reported as an encoded layer"
  fi
  [ ! -e "$scratch/layer.pmtiles" ] || fail "a failing $broken left a partial archive"
  grep -Fq "$broken broke" "$scratch/log" || fail "the $broken error was hidden"
done
[ "$VECTOR_ENCODER" = none ] || fail "a failed encoder was recorded as $VECTOR_ENCODER"
available=tippecanoe
broken=""
encode || fail "a working encoder was reported as failed"
[ "$VECTOR_ENCODER" = tippecanoe ] || fail "the encoder was recorded as $VECTOR_ENCODER"

echo "prepare-region option and encoder test passed"
