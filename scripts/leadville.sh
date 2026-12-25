#!/bin/sh
set -eu

case "${1:-}" in
  -h|--help)
    echo "usage: $0 [pilot-directory]"
    exit 0
    ;;
esac
pilot=${1:-reference-data/pilot}
build_url=${PROTOMAPS_BUILD_URL:-https://build.protomaps.com/20261129.pmtiles}
bounds=-106.55,39.13,-106.14,39.40
lands=https://gis.blm.gov/coarcgis/rest/services/lands/BLM_Colorado_Surface_Management_Agency/FeatureServer/1
roads=https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1
zim=wikivoyage_en_all_nopic_2026-09.zim

for tool in curl jq pmtiles ./talus; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required tool: $tool (run from the repository root after bun run build)" >&2
    exit 1
  fi
done

mkdir -p "$pilot/zim"
stage=$(mktemp -d "$pilot/.prepare-XXXXXX")
trap 'rm -r -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM

if [ ! -f "$pilot/leadville.pmtiles" ]; then
  pmtiles extract "$build_url" "$stage/leadville.pmtiles" --bbox="$bounds" --maxzoom=14
  pmtiles verify "$stage/leadville.pmtiles"
  printf '%s\n' "$build_url" > "$pilot/basemap-source.txt"
  mv "$stage/leadville.pmtiles" "$pilot/leadville.pmtiles"
fi
build_url=$(cat "$pilot/basemap-source.txt")

query() {
  curl --fail --silent --show-error --get "$1/query" \
    --data-urlencode 'where=1=1' --data-urlencode "geometry=$bounds" \
    --data 'geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects' \
    --data "$2"
}

acquire_overlay() {
  if [ -f "$pilot/$2.geojson" ]; then return; fi
  ids=$(query "$1" 'f=json&returnIdsOnly=true')
  printf '%s\n' "$ids" | jq -e '.objectIds | arrays | select(length > 0) | sort' > "$stage/expected"
  id_field=$(printf '%s\n' "$ids" | jq -er '.objectIdFieldName | strings')
  printf '%s\n' "$ids" | jq -r '
    .objectIds as $ids | range(0; ($ids | length); 200) as $i
    | $ids[$i:$i+200] | join(",")
  ' > "$stage/ids"
  while IFS= read -r batch; do
    curl --fail --silent --show-error --get "$1/query" \
      --data 'f=geojson&outSR=4326&outFields=*' \
      --data-urlencode "objectIds=$batch" > "$stage/page-$2-${batch%%,*}.json"
  done < "$stage/ids"
  jq -ces --slurpfile expected "$stage/expected" --arg field "$id_field" '
    select(all(.[]; .type == "FeatureCollection" and .exceededTransferLimit != true))
    | {type: "FeatureCollection", features: [.[].features[]]}
    | select(([.features[].properties[$field]] | sort) == $expected[0])
  ' "$stage"/page-"$2"-*.json > "$stage/$2.geojson"
  mv "$stage/$2.geojson" "$pilot/$2.geojson"
}

acquire_overlay "$lands" land
acquire_overlay "$roads" mvum
if [ ! -s "$pilot/zim/$zim" ]; then
  curl --fail --location --output "$stage/$zim" "https://download.kiwix.org/zim/wikivoyage/$zim"
  mv "$stage/$zim" "$pilot/zim/$zim"
fi

./talus import -library "$pilot/library" -title 'Leadville, Colorado' \
  -source "$build_url" -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 "$pilot/leadville.pmtiles"
./talus import -library "$pilot/library" -title 'BLM surface management' \
  -source "$lands" -attribution 'U.S. Bureau of Land Management' \
  -license 'See publisher metadata' "$pilot/land.geojson"
./talus import -library "$pilot/library" -title 'USFS motor vehicle use roads' \
  -source "$roads" -attribution 'U.S. Forest Service' \
  -license 'See publisher metadata' "$pilot/mvum.geojson"
./talus verify -library "$pilot/library"
