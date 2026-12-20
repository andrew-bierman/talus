#!/usr/bin/env bash
# Build a bounded, real Leadville trip pack for native offline playback proofs.
#
# Usage:
#   scripts/leadville-trip-pack.sh [out-dir]
#
# Fetches (once; kept for reuse under out-dir, default reference-data/pilot):
#   leadville.pmtiles     Protomaps OSM basemap extract of the Leadville bbox (maxzoom 14)
#   basemap-source.txt    The dated Protomaps build the extract came from
#   leadville-pois.geojson Named OSM points inside the bbox
#   places-source.txt     The OSM extract the points came from
# Rebuilds on every run with the given talus binary:
#   library/              Talus library holding the imported basemap
#   leadville-trip/       Trip pack (manifest.json, map.pmtiles, search.sqlite)
#
# This is the documented docs/trip-pack.md recipe without the BLM, MVUM and
# Wikivoyage layers, which the native trip pack does not carry.
#
# Environment:
#   TALUS_BIN            talus binary (default: ./talus)
#   PROTOMAPS_BUILD_URL  dated Protomaps build (default: newest listed build)
#   OSM_PBF_URL          OSM extract covering the bbox (default: Geofabrik Colorado)
#
# Requires: curl, python3, and for the fetch phase pmtiles and osmium.
set -euo pipefail

out=${1:-reference-data/pilot}
talus=${TALUS_BIN:-./talus}
bounds=-106.55,39.13,-106.14,39.40
pbf_url=${OSM_PBF_URL:-https://download.geofabrik.de/north-america/us/colorado-latest.osm.pbf}
curl_opts=(--fail --location --silent --show-error --retry 3 --connect-timeout 20 --speed-limit 50000 --speed-time 60)

require() {
  for tool in "$@"; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "ERROR: required tool not found: $tool" >&2
      exit 1
    fi
  done
}
require curl python3 "$talus"

mkdir -p "$out"
stage=$(mktemp -d "$out/.leadville-trip-XXXXXX")
trap 'rm -r -- "$stage"' EXIT

if [ ! -s "$out/leadville.pmtiles" ] || [ ! -s "$out/basemap-source.txt" ]; then
  require pmtiles
  build_url=${PROTOMAPS_BUILD_URL:-}
  if [ -z "$build_url" ]; then
    key=$(curl "${curl_opts[@]}" --max-time 60 https://build-metadata.protomaps.dev/builds.json |
      python3 -c 'import json, sys; print(sorted(b["key"] for b in json.load(sys.stdin))[-1])')
    build_url="https://build.protomaps.com/$key"
  fi
  echo "==> Extracting Leadville basemap from $build_url"
  attempt=1
  until timeout 900 pmtiles extract "$build_url" "$stage/leadville.pmtiles" --bbox="$bounds" --maxzoom=14; do
    if [ "$attempt" -ge 3 ]; then
      echo "ERROR: pmtiles extract failed $attempt times" >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    rm -f "$stage/leadville.pmtiles"
    sleep 10
  done
  pmtiles verify "$stage/leadville.pmtiles"
  mv "$stage/leadville.pmtiles" "$out/leadville.pmtiles"
  printf '%s\n' "$build_url" > "$out/basemap-source.txt"
fi

if [ ! -s "$out/leadville-pois.geojson" ] || [ ! -s "$out/places-source.txt" ]; then
  require osmium
  echo "==> Exporting named OSM points inside the bbox from $pbf_url"
  curl "${curl_opts[@]}" --max-time 1200 --output "$stage/region.osm.pbf" "$pbf_url"
  osmium extract --bbox="$bounds" "$stage/region.osm.pbf" -o "$stage/leadville.osm.pbf"
  osmium tags-filter --omit-referenced "$stage/leadville.osm.pbf" \
    n/amenity n/tourism n/leisure n/place n/shop n/natural n/information \
    -o "$stage/pois.osm.pbf"
  osmium export --geometry-types=point "$stage/pois.osm.pbf" -o "$stage/pois.geojson"
  mv "$stage/pois.geojson" "$out/leadville-pois.geojson"
  printf '%s\n' "$pbf_url" > "$out/places-source.txt"
fi

build_url=$(cat "$out/basemap-source.txt")
places_url=$(cat "$out/places-source.txt")

echo "==> Importing basemap and building the trip pack with $talus"
"$talus" import -library "$stage/library" -title 'Leadville, Colorado' \
  -source "$build_url" -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 "$out/leadville.pmtiles"
archive=$(sha256sum "$out/leadville.pmtiles" | cut -d' ' -f1)
"$talus" pack build -library "$stage/library" -archive "$archive" \
  -places "$out/leadville-pois.geojson" -out "$stage/leadville-trip" \
  -source "$places_url" -license ODbL-1.0 -attribution '© OpenStreetMap contributors' >/dev/null
"$talus" pack verify "$stage/leadville-trip"

hits=$("$talus" pack find "$stage/leadville-trip" 'Leadville')
printf '%s\n' "$hits" | python3 -c '
import json, sys
hits = json.load(sys.stdin) or []
names = [h.get("name", "") for h in hits]
if not any("Leadville" in n for n in names):
    raise SystemExit(f"ERROR: Leadville search returned no Leadville hit: {names}")
print(f"==> Leadville search: {len(hits)} hits, first={names[0]!r}")
'

rm -rf "$out/library" "$out/leadville-trip"
mv "$stage/library" "$out/library"
mv "$stage/leadville-trip" "$out/leadville-trip"
echo "==> Trip pack ready at $out/leadville-trip"
