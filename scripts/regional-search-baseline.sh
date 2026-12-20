#!/bin/sh
# Talus SQLite FTS5 baseline for the Colorado search trial.
#
# Usage: scripts/regional-search-baseline.sh <colorado.jsonl.zst> <talus-binary> <output-directory>
#
# Takes the Colorado subset written by scripts/photon-region.sh and keeps named
# nodes, ways, and relations whose key is in TALUS_FTS5_KEYS (the seven Osmium
# node classes, plus water and highway). Ways and relations become points from
# the Photon centroid. prepare-region.sh stays on named nodes. Builds a trip
# pack with `talus pack build` over a synthetic Colorado-wide library entry,
# then runs the pilot probes through `talus pack find`. Records the place
# count, build time, database size and per-query latency.
set -eu

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <colorado.jsonl.zst> <talus-binary> <output-directory>" >&2
  exit 2
fi
subset=$1
talus=$2
output=$3
if [ -e "$output" ]; then
  echo "Baseline output already exists: $output" >&2
  exit 1
fi
for tool in zstd jq sha256sum; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required tool on PATH: $tool" >&2
    exit 1
  fi
done

mkdir -p "$(dirname "$output")"
stage=$(mktemp -d "$(dirname "$output")/.baseline-XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
millis() { echo $(( ($(date +%s%N) - $1) / 1000000 )); }

# Named nodes, ways, and relations in the FTS5 classes, as GeoJSON points for
# `talus pack build`. Stream one feature per line. Slurping the Colorado subset
# (about 1.5 GB of JSON) into jq holds several times that in RAM on a shared machine.
# shellcheck source=scripts/lib/decompress.sh
. "$(CDPATH= cd -- "$(dirname "$0")" && pwd)/lib/decompress.sh"
# shellcheck source=scripts/lib/poi-classes.sh
. "$(CDPATH= cd -- "$(dirname "$0")" && pwd)/lib/poi-classes.sh"
talus_zstd_filter "$subset" "$stage/features.jsonl" jq -c --arg keys "$TALUS_FTS5_KEYS" '
  ($keys | split(" ")) as $keep
  | select(.type == "Place") | .content[]
  | select((.object_type | IN("N", "W", "R")) and (.osm_key | IN($keep[])) and ((.name.name // "") != ""))
  | { type: "Feature",
      geometry: { type: "Point", coordinates: .centroid },
      properties: ({ name: .name.name } + { (.osm_key): .osm_value }) }'
places=$(wc -l < "$stage/features.jsonl" | tr -d ' ')
awk 'BEGIN { printf "{\"type\":\"FeatureCollection\",\"features\":[" }
     NR > 1 { printf "," }
     { printf "%s", $0 }
     END { printf "]}\n" }' "$stage/features.jsonl" > "$stage/pois.geojson"
rm -f "$stage/features.jsonl"
geojson_bytes=$(wc -c < "$stage/pois.geojson")

# Talus takes map coverage from the library entry. The archive bytes are not
# read for search, so a tiny placeholder file stands in for a statewide map.
mkdir -p "$stage/library"
printf 'colorado-placeholder-archive\n' > "$stage/archive.pmtiles"
id=$(sha256sum "$stage/archive.pmtiles" | cut -d' ' -f1)
mkdir "$stage/library/$id"
mv "$stage/archive.pmtiles" "$stage/library/$id/archive.pmtiles"
bytes=$(wc -c < "$stage/library/$id/archive.pmtiles")
cat > "$stage/library/$id/manifest.json" <<JSON
{"tileType":"mvt","role":"basemap","id":"$id","title":"Colorado placeholder","source":"https://download.geofabrik.de/north-america/us/colorado.html","attribution":"© OpenStreetMap contributors","license":"ODbL-1.0","bytes":$bytes,"sha256":"$id","bounds":[-109.0603,36.9924,-102.0415,41.0034]}
JSON

build_start=$(date +%s%N)
"$talus" pack build -library "$stage/library" -archive "$id" -places "$stage/pois.geojson" \
  -out "$stage/pack" -source https://download.geofabrik.de/north-america/us/colorado.html \
  -license ODbL-1.0 -attribution '© OpenStreetMap contributors' > "$stage/build.log" 2>&1 || {
  echo "talus pack build failed:" >&2
  cat "$stage/build.log" >&2
  exit 1
}
build_ms=$(millis "$build_start")
db_bytes=$(wc -c < "$stage/pack/search.sqlite")
rm "$stage/pois.geojson"

printf 'query\tcold_ms\twarm_median_ms\ttop_hit\ttop3\n' > "$stage/queries.tsv"
for q in Leadville 'Mount Elbert' 'Turquoise Lake' 'Mineral Belt Trail' 'Independence Pass' \
  'Tennessee Pass' 'Twin Lakes' 'Harrison Avenue' 'Leadvile' 'Ouray'; do
  start=$(date +%s%N)
  if ! body=$("$talus" pack find "$stage/pack" "$q" 2>"$stage/find.err"); then
    echo "talus pack find failed for '$q'" >&2
    cat "$stage/find.err" >&2
    exit 1
  fi
  cold=$(millis "$start")
  warm=""
  for _ in 1 2 3 4 5; do
    start=$(date +%s%N)
    if ! "$talus" pack find "$stage/pack" "$q" >/dev/null 2>>"$stage/find.err"; then
      echo "talus pack find failed for '$q'" >&2
      cat "$stage/find.err" >&2
      exit 1
    fi
    warm="$warm $(millis "$start")"
  done
  median=$(printf '%s\n' $warm | sort -n | sed -n 3p)
  if ! names=$(printf '%s' "$body" | jq -r '[.[:3][].name] | join("|")'); then
    echo "talus pack find returned unreadable results for '$q'" >&2
    printf '%s\n' "$body" >&2
    exit 1
  fi
  first=${names%%|*}
  printf '%s\t%s\t%s\t%s\t%s\n' "$q" "$cold" "$median" "${first:-<none>}" "${names:-<none>}" >> "$stage/queries.tsv"
done
printf '{"places":%s,"geojsonBytes":%s,"buildMs":%s,"databaseBytes":%s}\n' \
  "$places" "$geojson_bytes" "$build_ms" "$db_bytes" > "$stage/baseline.json"
cat "$stage/baseline.json" "$stage/queries.tsv"
rm -rf "$stage/library"
mv -T --no-clobber "$stage" "$output"
if [ -d "$stage" ]; then
  echo "Baseline output already exists: $output" >&2
  exit 1
fi
trap - EXIT
