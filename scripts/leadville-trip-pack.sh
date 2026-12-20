#!/usr/bin/env bash
# Build a bounded, real Leadville trip pack for native offline playback proofs.
#
# Usage:
#   scripts/leadville-trip-pack.sh [out-dir]
#
# Produces, under out-dir (default: reference-data/pilot):
#   leadville.pmtiles     Protomaps OSM basemap extract of the Leadville bbox (maxzoom 14)
#   basemap-source.txt    The dated Protomaps build the extract came from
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
# Requires: pmtiles, osmium, curl, python3.
set -euo pipefail

out=${1:-reference-data/pilot}
talus=${TALUS_BIN:-./talus}
bounds=-106.55,39.13,-106.14,39.40
pbf_url=${OSM_PBF_URL:-https://download.geofabrik.de/north-america/us/colorado-latest.osm.pbf}

for tool in pmtiles osmium curl python3 "$talus"; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: required tool not found: $tool" >&2
    exit 1
  fi
done

if [ -z "${PROTOMAPS_BUILD_URL:-}" ]; then
  key=$(curl --fail --silent --show-error --retry 3 https://build-metadata.protomaps.dev/builds.json |
    python3 -c 'import json, sys; print(sorted(b["key"] for b in json.load(sys.stdin))[-1])')
  PROTOMAPS_BUILD_URL="https://build.protomaps.com/$key"
fi

mkdir -p "$out"
stage=$(mktemp -d "$out/.leadville-trip-XXXXXX")
trap 'rm -r -- "$stage"' EXIT

echo "==> Extracting Leadville basemap from $PROTOMAPS_BUILD_URL"
pmtiles extract "$PROTOMAPS_BUILD_URL" "$stage/leadville.pmtiles" --bbox="$bounds" --maxzoom=14
pmtiles verify "$stage/leadville.pmtiles"

echo "==> Exporting named OSM points inside the bbox from $pbf_url"
curl --fail --location --silent --show-error --retry 3 --output "$stage/region.osm.pbf" "$pbf_url"
osmium extract --bbox="$bounds" "$stage/region.osm.pbf" -o "$stage/leadville.osm.pbf"
osmium tags-filter --omit-referenced "$stage/leadville.osm.pbf" \
  n/amenity n/tourism n/leisure n/place n/shop n/natural n/information \
  -o "$stage/pois.osm.pbf"
osmium export --geometry-types=point "$stage/pois.osm.pbf" -o "$stage/pois.geojson"

echo "==> Importing basemap and building the trip pack"
"$talus" import -library "$stage/library" -title 'Leadville, Colorado' \
  -source "$PROTOMAPS_BUILD_URL" -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 "$stage/leadville.pmtiles"
archive=$(sha256sum "$stage/leadville.pmtiles" | cut -d' ' -f1)
"$talus" pack build -library "$stage/library" -archive "$archive" \
  -places "$stage/pois.geojson" -out "$stage/leadville-trip" \
  -source "$pbf_url" -license ODbL-1.0 -attribution '© OpenStreetMap contributors' >/dev/null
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
mv "$stage/leadville.pmtiles" "$out/leadville.pmtiles"
printf '%s\n' "$PROTOMAPS_BUILD_URL" > "$out/basemap-source.txt"
echo "==> Trip pack ready at $out/leadville-trip"
