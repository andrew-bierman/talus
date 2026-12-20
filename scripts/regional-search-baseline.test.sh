#!/bin/sh
# Offline check for the streamed place filter in regional-search-baseline.sh.
# A two-feature Photon subset must keep the named node and drop the way.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
recipe=$script_dir/regional-search-baseline.sh
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 65536 52 "$repo_root")
scratch=$(mktemp -d "$tmp_base/.baseline-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

talus=${TALUS_BIN:-$scratch/talus}
if [ ! -x "$talus" ]; then
  (cd "$repo_root" && GOMAXPROCS="${GOMAXPROCS:-4}" go build -o "$talus" .)
fi

{
  printf '%s\n' '{"type":"NominatimDumpFile","content":{"version":"0.1.0"}}'
  printf '%s\n' '{"type":"CountryInfo","content":[]}'
  printf '%s\n' '{"type":"Place","content":[{"object_type":"N","osm_key":"place","osm_value":"town","name":{"name":"Leadville"},"centroid":[-106.2925,39.2508]},{"object_type":"W","osm_key":"place","osm_value":"town","name":{"name":"Dropped Way"},"centroid":[-106.2,39.2]}]}'
} | zstd -q > "$scratch/subset.jsonl.zst"

"$recipe" "$scratch/subset.jsonl.zst" "$talus" "$scratch/out"
places=$(jq -r '.places' "$scratch/out/baseline.json")
if [ "$places" != "1" ]; then
  echo "baseline kept $places places, want 1" >&2
  exit 1
fi
hit=$(awk -F '\t' '$1 == "Leadville" { print $4 }' "$scratch/out/queries.tsv")
if [ "$hit" != "Leadville" ]; then
  echo "Leadville probe top hit '$hit', want Leadville" >&2
  exit 1
fi
echo "regional-search-baseline filter test passed"
