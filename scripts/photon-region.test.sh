#!/bin/sh
# Offline check for the Colorado filter in scripts/photon-region.sh. Builds a
# tiny Photon-style dump and verifies that header lines and in-state places are
# kept, while out-of-state centroids and places naming another state are dropped.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
recipe=$script_dir/photon-region.sh
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 65536 52 "$repo_root")
scratch=$(mktemp -d "$tmp_base/.photon-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

place() { # id lon lat state-fragment
  printf ' {"type":"Place","content":[{"place_id":"%s","name":{"name":"P%s"},"centroid":[%s,%s]%s}]}\n' "$1" "$1" "$2" "$3" "$4"
}
{
  printf '{"type":"NominatimDumpFile","content":{"version":"0.1.0","database_version":"1.0.0-4"}}\n'
  printf ' {"type":"CountryInfo","content":[{"country_code":"us","name":{"name":"United States"}}]}\n'
  place 1 -106.2925 39.2508 ',"address":{"state":"Colorado"}'   # kept: Leadville
  place 2 -105.9 39.1 ''                                         # kept: no state in address
  place 3 -104.99 39.74 ',"address":{"state":"Colorado","city":"Denver"}' # kept
  place 4 -104.8 41.3 ',"address":{"state":"Colorado"}'           # dropped: centroid in Wyoming
  place 5 -111.9 40.7 ',"address":{"state":"Colorado"}'           # dropped: centroid in Utah
  place 6 -108.0 40.9 ',"address":{"state":"Utah"}'               # dropped: names Utah
  place 7 -97.0 38.0 ''                                           # dropped: Kansas
} | zstd -q > "$scratch/dump.jsonl.zst"

PHOTON_FILTER_ONLY=1 PHOTON_MIN_PLACES=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/out"
got=$(sed -n '3,$p' "$scratch/out/colorado.jsonl" | grep -o '"place_id":"[0-9]*"' | tr -d '"place_id:' | paste -sd, -)
if [ "$got" != "1,2,3" ]; then
  echo "Colorado filter kept places '$got', want 1,2,3" >&2
  exit 1
fi
if ! sed -n 1p "$scratch/out/colorado.jsonl" | grep -q '"type":"NominatimDumpFile"' ||
  ! sed -n 2p "$scratch/out/colorado.jsonl" | grep -q '"type":"CountryInfo"'; then
  echo "Dump header lines were not kept" >&2
  exit 1
fi

if PHOTON_FILTER_ONLY=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/under" 2>/dev/null; then
  echo "A dump with too few Colorado places was accepted" >&2
  exit 1
fi
if PHOTON_FILTER_ONLY=1 PHOTON_MIN_PLACES=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/out" 2>/dev/null; then
  echo "An existing output directory was accepted" >&2
  exit 1
fi
echo "photon-region filter test passed"
